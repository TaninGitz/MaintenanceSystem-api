// Timed repair jobs (B10, spec §9.3 / §6.2 auto-close / §9.2 reminder). Run every minute from
// server.js (setInterval — user 2026-11-21: no node-cron). Every write is a conditional update on
// the state it read, so a slow tick, an overlapping tick or a second API instance can't notify
// twice or close twice. Rules are pure (utils/notifyRules); calendar reads via loadCalendar;
// thresholds are system settings (utils/settings, B12d).
const prisma = require('../utils/prismaClient');
const settings = require('../utils/settings');
const { escalationStep, reminderDue, autoCloseDue, confirmLeads } = require('../utils/notifyRules');
const { notify } = require('../utils/notifier');
const { loadCalendar } = require('../utils/calendarData');
const { opDate, isOffAt, netDowntime } = require('../utils/workCalendar'); // B17: days run 07:00 → 07:00
const { autoCutDue, autoCutAt } = require('../utils/workLogEdit');

const INFO = { id: true, code: true, impact: true, status: true, reportedAt: true, lineId: true, departmentId: true, reportedById: true, machine: { select: { code: true } } };
const ageMin = (from, now) => Math.floor((now.getTime() - new Date(from).getTime()) / 60000);

// OPEN too long → leader (X), supervisor (Y / Line stop at X). Lines off today: Line stops only.
async function escalate(now, S) {
    const open = await prisma.repairRequest.findMany({ where: { status: 'OPEN', escalationLevel: { lt: 2 } }, select: { ...INFO, escalationLevel: true } });
    const today = opDate(now);
    const offCache = new Map();
    const lineOff = async (lineId) => {
        // B15: off RIGHT NOW (a half-day holiday's afternoon counts, its morning doesn't)
        if (!offCache.has(lineId)) offCache.set(lineId, isOffAt(now, await loadCalendar(prisma, { lineId, from: today, to: today })));
        return offCache.get(lineId);
    };
    let sent = 0;
    for (const r of open) {
        const step = escalationStep(r, now, S, await lineOff(r.lineId));
        if (!step.notify.length) continue;
        sent += await prisma.$transaction(async (tx) => {
            const res = await tx.repairRequest.updateMany({ where: { id: r.id, status: 'OPEN', escalationLevel: r.escalationLevel }, data: { escalationLevel: step.level } });
            if (res.count === 0) return 0; // taken or escalated meanwhile
            const stop = r.impact === 'LINE_STOP';
            const spec = { to: { roles: step.notify }, type: 'ESCALATE', title: `ยังไม่มีคนรับงาน${stop ? ' · เครื่องหยุด' : ''} ${r.machine.code}`, body: `${r.code} · รอ ${ageMin(r.reportedAt, now)} นาที`, sound: stop };
            return notify(tx, [spec], { requestId: r.id });
        });
    }
    return sent;
}

// DONE, nobody confirmed for CONFIRM_REMIND_HOURS → remind everyone who may confirm: leads of the
// reporting department + of the department owning the line (B8c, notifyRules.confirmLeads).
async function remind(now, S) {
    const done = await prisma.repairRequest.findMany({
        where: { status: 'DONE' },
        select: { ...INFO, lastDoneAt: true, confirmRemindedAt: true, line: { select: { departmentId: true } } },
    });
    let sent = 0;
    for (const r of done) {
        const leads = confirmLeads({ departmentId: r.departmentId, lineDepartmentId: r.line?.departmentId });
        if (!leads.length || !reminderDue(r, now, S.CONFIRM_REMIND_HOURS)) continue;
        sent += await prisma.$transaction(async (tx) => {
            const res = await tx.repairRequest.updateMany({ where: { id: r.id, status: 'DONE', confirmRemindedAt: r.confirmRemindedAt }, data: { confirmRemindedAt: now } });
            if (res.count === 0) return 0;
            const body = `${r.code} · ซ่อมเสร็จ ${ageMin(r.lastDoneAt, now)} นาทีแล้ว`;
            const specs = leads.map((to) => ({ to, type: 'CONFIRM_REMINDER', title: `รอยืนยันรับเครื่อง ${r.machine.code}`, body, sound: false }));
            return notify(tx, specs, { requestId: r.id });
        });
    }
    return sent;
}

// DONE with no rework for AUTO_CLOSE_WORK_HOURS of the line's WORKING time → CLOSED by the system
// (spec §6.2 / §15 #2, #11). The downtime already ended at lastDoneAt, WorkLogs are closed (B7).
async function autoClose(now, S) {
    const done = await prisma.repairRequest.findMany({ where: { status: 'DONE', lastDoneAt: { not: null } }, select: { id: true, code: true, lineId: true, lastDoneAt: true } });
    let closed = 0;
    for (const r of done) {
        const cal = await loadCalendar(prisma, { lineId: r.lineId, from: opDate(r.lastDoneAt), to: opDate(now) });
        if (!autoCloseDue(netDowntime(r.lastDoneAt, now, cal).netMin, S.AUTO_CLOSE_WORK_HOURS)) continue;
        closed += await prisma.$transaction(async (tx) => {
            const res = await tx.repairRequest.updateMany({ where: { id: r.id, status: 'DONE', lastDoneAt: r.lastDoneAt }, data: { status: 'CLOSED', closedAt: now, autoClosed: true } });
            if (res.count === 0) return 0; // confirmed / reworked meanwhile
            await tx.repairStatusLog.create({ data: { requestId: r.id, fromStatus: 'DONE', toStatus: 'CLOSED', actorId: null, at: now, note: `ปิดอัตโนมัติ — ไม่มีการตีกลับภายใน ${S.AUTO_CLOSE_WORK_HOURS} ชม. ทำงาน` } });
            return 1;
        });
    }
    return closed;
}

// B7c: a WorkLog open for WORKLOG_AUTO_CUT_HOURS = forgotten "stop" (no shifts) → end it at
// startedAt + X (not now — a late tick must not add hours), flag autoCut, tell the technician +
// leaders to check the time. The request stays IN_PROGRESS; whoever really is still on it starts again.
async function cutStaleWorkLogs(now, S) {
    const H = S.WORKLOG_AUTO_CUT_HOURS;
    const stale = await prisma.workLog.findMany({
        where: { endedAt: null, startedAt: { lte: new Date(now.getTime() - H * 3600 * 1000) } },
        select: { id: true, userId: true, requestId: true, startedAt: true, endedAt: true, user: { select: { name: true } }, request: { select: { code: true, machine: { select: { code: true } } } } },
    });
    let cut = 0;
    for (const l of stale) {
        if (!autoCutDue(l, now, H)) continue;
        cut += await prisma.$transaction(async (tx) => {
            const res = await tx.workLog.updateMany({ where: { id: l.id, endedAt: null }, data: { endedAt: autoCutAt(l, H), autoCut: true } });
            if (res.count === 0) return 0; // stopped meanwhile
            const body = `${l.request.code} · ${l.user.name} · เปิดค้างเกิน ${H} ชม. — กรุณาตรวจเวลา`;
            const title = `ตัดเวลาทำงานอัตโนมัติ ${l.request.machine.code}`;
            await notify(tx, [{ to: { userIds: [l.userId] }, type: 'WORKLOG_AUTO_CUT', title, body, sound: false }, { to: { roles: ['LEADER'] }, type: 'WORKLOG_AUTO_CUT', title, body, sound: false }], { requestId: l.requestId });
            return 1;
        });
    }
    return cut;
}

// Settings are read once per tick (B12d) — a change applies to open requests on the next tick.
async function tick(now = new Date()) {
    const S = await settings.load();
    const out = { escalated: await escalate(now, S), reminded: await remind(now, S), autoClosed: await autoClose(now, S), workLogsCut: await cutStaleWorkLogs(now, S) };
    return out;
}

// setInterval with an overlap guard: a tick that runs long is never started twice in parallel.
function start(everyMs = 60_000) {
    let running = false;
    const run = async () => {
        if (running) return;
        running = true;
        try {
            await tick();
        } catch (e) {
            console.error('[repairJobs]', e.message);
        } finally {
            running = false;
        }
    };
    const timer = setInterval(run, everyMs);
    setTimeout(run, 5_000); // first pass shortly after boot
    return () => clearInterval(timer);
}

module.exports = { tick, start, escalate, remind, autoClose, cutStaleWorkLogs };
