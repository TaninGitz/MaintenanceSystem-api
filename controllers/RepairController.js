const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { savePhoto, getFullPath } = require('../utils/storageProvider');
const P = require('../utils/repairPolicy');
const settings = require('../utils/settings');
const { actorDeptIds, deptFilter } = require('../utils/userDepartments');
const { allowedActions, canView, validateStoppedAt, validateReport, validateDone, validateReason } = require('../utils/repairFlow');
const { nextCode } = require('../utils/repairCode');
const { computeDowntime } = require('../utils/repairDowntime');
const { manMinutes, buildTeam, planPrimaryChange } = require('../utils/repairTeam');
const { sortQueue, QUEUE_MINE_STATUSES } = require('../utils/repairQueue');
const { machineStatus } = require('../utils/lineBoard');
const { boardColumns, boardSummary, techLoad, BOARD_STATUSES } = require('../utils/repairBoard');
const { timeSegments: timeSeg, repairTiming, buildTimeline } = require('../utils/repairTimeline');
const { listFilter, exportRow, EXPORT_COLUMNS, EXPORT_MAX } = require('../utils/repairListFilter');
const { sendExcel, sendExcelWorkbook } = require('../utils/excelHelper');
const { detailSheets } = require('../utils/repairDetailExport');
const { eventNotifications } = require('../utils/notifyRules');
const { notify } = require('../utils/notifier');
const { bangkokDayRange } = require('../utils/dateRange');
const { canEditWorkLogs, validateEndEdit } = require('../utils/workLogEdit');
const { validatePartLines, unknownPartError, mergeLines, partsText } = require('../utils/repairParts');
const { diffFields } = require('../utils/auditDiff');

// ใบแจ้งซ่อม (B6, spec §6–§8). Every action is guarded by repairFlow.allowedActions (the same
// list the UI gets), every status change is a conditional update (WHERE status = <from>) +
// a RepairStatusLog row in one transaction — double clicks / two people at once → 409.
// B7: every action first locks the request row, so team / WorkLog changes on one request run
// one after another; starting work also locks the user row (one job at a time, spec §7).
const STALE = 'ใบนี้ถูกเปลี่ยนสถานะโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const NOT_FOUND = 'ไม่พบใบแจ้งซ่อม';
const FORBIDDEN = 'ไม่มีสิทธิ์ทำรายการนี้ในสถานะนี้';

class HttpError extends Error {
    constructor(status, message, extra = {}) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}

const actorOf = (req) => ({ id: req.user.sub, departmentId: req.user.departmentId ?? null, departmentIds: req.user.departmentIds, permissions: req.user.permissions ?? [] }); // B25 departmentIds
const NAME = { select: { id: true, name: true, employeeCode: true } };
// B19 avatars: which of these users have a photo. Never add photoPath to NAME — it would ship the
// path (served by the unauthenticated /uploads) in every repair response.
async function photoIdsOf(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return [];
    const rows = await prisma.user.findMany({ where: { id: { in: unique }, photoPath: { not: null } }, select: { id: true } });
    return rows.map((u) => u.id);
}
const CODE = { select: { id: true, group: true, code: true, name: true, status: true } };
const COMP = { select: { id: true, name: true, status: true, componentTypeId: true } };
// B13b parts: one line = master part or "อื่นๆ" (utils/repairParts)
const PART_SELECT = {
    id: true, kind: true, statusLogId: true, sparePartId: true, partOther: true, unitOther: true, qty: true,
    sparePart: { select: { id: true, code: true, name: true, unit: true, status: true } },
};
const LIST_INCLUDE = {
    machine: { select: { id: true, code: true, name: true } },
    line: { select: { id: true, code: true, name: true, status: true, departmentId: true } },
    reportedBy: NAME,
    symptomCode: CODE,
    assignments: { where: { leftAt: null }, orderBy: { joinedAt: 'asc' }, include: { user: NAME } },
    workLogs: { where: { endedAt: null }, select: { userId: true } },
    parts: { where: { kind: 'WAITING' }, orderBy: { id: 'asc' }, select: PART_SELECT },
};
const DETAIL_INCLUDE = {
    ...LIST_INCLUDE,
    department: { select: { id: true, code: true, name: true, status: true } },
    closedBy: NAME,
    causeCode: CODE,
    actionCode: CODE,
    reportedComponent: COMP,
    actualComponent: COMP,
    statusLogs: { orderBy: { id: 'asc' }, include: { actor: NAME } },
    attachments: { orderBy: { id: 'asc' }, select: { id: true, stage: true, createdAt: true, uploadedById: true } },
    parts: { orderBy: { id: 'asc' }, select: PART_SELECT },
};

// API shape: primaryTech + helpers instead of the raw arrays; memberIds / workingIds feed
// repairFlow.allowedActions, lineDepartmentId feeds canView (B8).
function shape({ assignments = [], workLogs = [], parts = [], ...r }) {
    const primary = assignments.find((a) => a.role === 'PRIMARY')?.user ?? null;
    return {
        ...r,
        waitingParts: r.status === 'ON_HOLD' ? latestRound(parts).map(partLine) : [],
        lineDepartmentId: r.line?.departmentId ?? null,
        primaryTech: primary,
        primaryTechId: primary?.id ?? null,
        helpers: assignments.filter((a) => a.role === 'HELPER').map((a) => a.user),
        memberIds: assignments.map((a) => a.userId),
        workingIds: workLogs.map((l) => l.userId),
    };
}

// API shape of a part line (qty Decimal → number)
const partLine = (l) => ({ id: l.id, sparePartId: l.sparePartId, sparePart: l.sparePart, partOther: l.partOther, unitOther: l.unitOther, qty: Number(l.qty) });
function latestRound(parts) {
    const waiting = parts.filter((p) => p.kind === 'WAITING' && p.statusLogId != null);
    const last = Math.max(-1, ...waiting.map((p) => p.statusLogId));
    return waiting.filter((p) => p.statusLogId === last);
}

// Detail: used parts, every hold round (with its log row), and what the done form starts from —
// the used list if any (rework / edit), else every round waited for merged (user 2026-11-30).
function partsView(parts, statusLogs) {
    const used = parts.filter((p) => p.kind === 'USED').map(partLine);
    const rounds = statusLogs
        .filter((l) => l.toStatus === 'ON_HOLD')
        .map((l) => ({ statusLogId: l.id, at: l.at, note: l.note, lines: parts.filter((p) => p.kind === 'WAITING' && p.statusLogId === l.id).map(partLine) }))
        .filter((x) => x.lines.length);
    const waitingAll = parts.filter((p) => p.kind === 'WAITING').map(partLine);
    const prefill = (used.length ? used : mergeLines(waitingAll)).map(({ sparePartId, partOther, unitOther, qty }) => ({ sparePartId, partOther, unitOther, qty }));
    return { used, waitingRounds: rounds, prefill };
}

// body.parts → validated lines whose master parts are active (or already on this request).
async function partLinesOf(client, raw, keepIds = []) {
    const v = validatePartLines(raw);
    if (!v.ok) throw new HttpError(400, v.message);
    const ids = [...new Set(v.lines.filter((l) => l.sparePartId).map((l) => l.sparePartId))];
    const active = ids.length ? await client.sparePart.findMany({ where: { id: { in: ids }, status: 'use' }, select: { id: true } }) : [];
    const err = unknownPartError(v.lines, new Set([...active.map((p) => p.id), ...keepIds]));
    if (err) throw new HttpError(400, err);
    return v.lines;
}
const lineData = (requestId, kind, statusLogId) => (l) => ({ requestId, kind, statusLogId, sparePartId: l.sparePartId, partOther: l.partOther, unitOther: l.unitOther, qty: l.qty });
async function linesText(client, lines) {
    const ids = lines.filter((l) => l.sparePartId).map((l) => l.sparePartId);
    const parts = ids.length ? await client.sparePart.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true, unit: true } }) : [];
    return partsText(lines.map((l) => ({ ...l, sparePart: parts.find((p) => p.id === l.sparePartId) ?? null })));
}
// USED is one set per request: replace it
async function replaceUsed(tx, requestId, lines) {
    await tx.repairPart.deleteMany({ where: { requestId, kind: 'USED' } });
    if (lines.length) await tx.repairPart.createMany({ data: lines.map(lineData(requestId, 'USED', null)) });
}

// list + export: visibility scope AND the page's filters (utils/repairListFilter).
function listWhere(req, actor) {
    const f = listFilter(req.query, actor);
    if (!f.ok) throw new HttpError(400, f.message);
    return { AND: [scopeWhere(actor), ...f.value] };
}

// Visibility as a Prisma where (mirrors repairFlow.canView).
function scopeWhere(actor) {
    const perms = actor.permissions;
    if (perms.includes('repair.view.all')) return {};
    const or = [{ reportedById: actor.id }];
    const mine = actorDeptIds(actor); // B25: home + looked-after departments
    if (perms.includes('repair.view.dept') && mine.length) {
        or.push({ departmentId: deptFilter(mine) }, { line: { departmentId: deptFilter(mine) } });
    }
    return { OR: or };
}

async function loadForAction(client, id, actor) {
    const r = await client.repairRequest.findUnique({ where: { id }, include: LIST_INCLUDE });
    if (!r) throw new HttpError(404, NOT_FOUND);
    const s = shape(r);
    if (!canView(s, actor)) throw new HttpError(404, NOT_FOUND);
    return s;
}

async function activeCode(client, id, group) {
    if (!id) return true;
    return !!(await client.failureCode.findFirst({ where: { id, group, status: 'use' }, select: { id: true } }));
}
async function activeComponentOf(client, id, machineId) {
    if (!id) return true;
    return !!(await client.component.findFirst({ where: { id, machineId, status: 'use' }, select: { id: true } }));
}

// Conditional status change + log row. Throws 409 if someone else moved it first.
// at = the action's clock (same instant as leftAt / lastDoneAt written with it — B9b timeline)
async function move(tx, r, to, actorId, { data = {}, note = null, at = undefined } = {}) {
    const res = await tx.repairRequest.updateMany({ where: { id: r.id, status: r.status }, data: { status: to, ...data } });
    if (res.count === 0) throw new HttpError(409, STALE);
    return tx.repairStatusLog.create({ data: { requestId: r.id, fromStatus: r.status, toStatus: to, actorId, note, at } });
}

const WORK_LOG_SELECT = {
    id: true, userId: true, startedAt: true, endedAt: true, autoCut: true, editedAt: true, editNote: true,
    editedBy: { select: { name: true } },
};

const lockRequest = (tx, id) => tx.$executeRaw`UPDATE [dbo].[repair_requests] SET [status] = [status] WHERE [id] = ${id}`;

// userIds null = everyone on the request.
async function closeAssignments(tx, requestId, userIds, at) {
    await tx.assignment.updateMany({ where: { requestId, leftAt: null, ...(userIds ? { userId: { in: userIds } } : {}) }, data: { leftAt: at } });
}
async function closeWork(tx, requestId, userIds, at) {
    const res = await tx.workLog.updateMany({ where: { requestId, endedAt: null, ...(userIds ? { userId: { in: userIds } } : {}) }, data: { endedAt: at } });
    return res.count;
}

// One job at a time (spec §7): lock the user row (no-op UPDATE) so two "start" calls by the same
// person run in turn, stop whatever they are working on elsewhere, then open a log here.
// Returns the codes of requests whose work was stopped (the UI tells the user).
async function openWork(tx, requestId, userId, at) {
    await tx.$executeRaw`UPDATE [dbo].[users] SET [status] = [status] WHERE [id] = ${userId}`;
    const open = await tx.workLog.findMany({ where: { userId, endedAt: null }, select: { id: true, requestId: true, request: { select: { code: true } } } });
    if (open.some((l) => l.requestId === requestId)) return [];
    if (open.length) await tx.workLog.updateMany({ where: { id: { in: open.map((l) => l.id) } }, data: { endedAt: at } });
    await tx.workLog.create({ data: { requestId, userId, startedAt: at } });
    return open.map((l) => l.request.code);
}

async function findTech(tx, body) {
    const techId = parseInt(body.techId);
    if (!techId) throw new HttpError(400, 'กรุณาเลือกช่าง');
    const tech = await tx.user.findFirst({ where: { id: techId, status: 'use', roles: { some: { role: { status: 'use', permissions: { some: { permission: { code: 'repair.work' } } } } } } }, select: { id: true, name: true } });
    if (!tech) throw new HttpError(400, 'ไม่พบช่าง หรือผู้ใช้นี้ไม่ใช่ช่าง');
    return tech;
}

async function validateDoneInput(client, r, body) {
    const input = validateDone(body, r.impact);
    if (!input.ok) throw new HttpError(400, input.message);
    const v = input.value;
    if (!(await activeComponentOf(client, v.actualComponentId, r.machineId))) throw new HttpError(400, 'จุดเสียจริงต้องเป็น Component ของเครื่องนี้ที่ใช้งานอยู่');
    if (!(await activeCode(client, v.causeCodeId, 'CAUSE'))) throw new HttpError(400, 'ไม่พบรหัสสาเหตุ หรือถูกปิดใช้งาน');
    if (!(await activeCode(client, v.actionCodeId, 'ACTION'))) throw new HttpError(400, 'ไม่พบรหัสการแก้ไข หรือถูกปิดใช้งาน');
    return v;
}

// One handler per action — r = current request (shaped), a = actor, now = this request's clock.
const ACTIONS = {
    claim: (tx, r, a, body, now) =>
        move(tx, r, 'ASSIGNED', a.id, { at: now, data: { firstAssignedAt: now } }).then(() =>
            tx.assignment.create({ data: { requestId: r.id, userId: a.id, role: 'PRIMARY', assignedById: a.id, joinedAt: now } })
        ),

    // Set / change the primary (spec §7). body { techId, keepAsHelper } — keepAsHelper false = transfer.
    assign: async (tx, r, a, body, now) => {
        const tech = await findTech(tx, body);
        const keepOld = body.keepAsHelper === true;
        const plan = planPrimaryChange({ primaryId: r.primaryTechId, memberIds: r.memberIds, newId: tech.id, keepOld });
        if (!plan.ok) throw new HttpError(400, plan.message);
        const { closeUserIds, create, stopWorkUserIds } = plan.value;
        if (r.status === 'OPEN') {
            await move(tx, r, 'ASSIGNED', a.id, { at: now, data: { firstAssignedAt: now }, note: `มอบหมายให้ ${tech.name}` });
        } else {
            const changes = { primaryTech: { from: r.primaryTech?.name ?? null, to: tech.name } };
            if (r.primaryTechId) changes.oldPrimaryStaysAsHelper = { from: null, to: keepOld };
            await logAudit(tx, { entityType: 'RepairRequest', entityId: r.id, action: 'update', actorId: a.id, changes });
        }
        if (closeUserIds.length) await closeAssignments(tx, r.id, closeUserIds, now);
        if (stopWorkUserIds.length) await closeWork(tx, r.id, stopWorkUserIds, now);
        for (const c of create) await tx.assignment.create({ data: { requestId: r.id, userId: c.userId, role: c.role, assignedById: a.id, joinedAt: now } });
        return { event: { wasOpen: r.status === 'OPEN', newPrimary: tech, oldPrimary: r.primaryTech, keptAsHelper: keepOld } };
    },

    start: async (tx, r, a, body, now) => {
        await move(tx, r, 'IN_PROGRESS', a.id, { at: now });
        return openWork(tx, r.id, a.id, now);
    },

    hold: async (tx, r, a, body, now) => {
        const reason = validateReason(body.reason, 'เหตุผลที่รอ / อะไหล่ที่รอ');
        if (!reason.ok) throw new HttpError(400, reason.message);
        const lines = await partLinesOf(tx, body.parts); // B13b: optional, kept per round
        const log = await move(tx, r, 'ON_HOLD', a.id, { at: now, data: { holdReason: reason.value }, note: reason.value });
        if (lines.length) await tx.repairPart.createMany({ data: lines.map(lineData(r.id, 'WAITING', log.id)) });
        await closeWork(tx, r.id, null, now); // spec §6.2: everyone's WorkLog stops
        if (lines.length) return { event: { reason: `${reason.value} · รอ: ${await linesText(tx, lines)}` } };
    },

    resume: async (tx, r, a, body, now) => {
        await move(tx, r, 'IN_PROGRESS', a.id, { at: now, data: { holdReason: null } });
        return openWork(tx, r.id, a.id, now); // only the person who resumes (user 2026-11-21)
    },

    done: async (tx, r, a, body, now) => {
        const v = await validateDoneInput(tx, r, body);
        if (Array.isArray(body.parts)) {
            // B13b (optional) — not sent = keep what a rework round already recorded
            const used = await tx.repairPart.findMany({ where: { requestId: r.id, kind: 'USED' }, select: { sparePartId: true } });
            await replaceUsed(tx, r.id, await partLinesOf(tx, body.parts, used.map((p) => p.sparePartId).filter(Boolean)));
        } else if (body.parts != null) throw new HttpError(400, 'รายการอะไหล่ไม่ถูกต้อง');
        const { netMin } = await computeDowntime(tx, { ...r, lastDoneAt: now });
        await move(tx, r, 'DONE', a.id, { at: now, data: { ...v, lastDoneAt: now, downtimeNetMin: netMin } });
        await closeWork(tx, r.id, null, now);
    },

    confirm: (tx, r, a, body, now) => move(tx, r, 'CLOSED', a.id, { at: now, data: { closedAt: now, closedById: a.id } }),

    rework: async (tx, r, a, body, now) => {
        const reason = validateReason(body.reason, 'เหตุผลที่ตีกลับ');
        if (!reason.ok) throw new HttpError(400, reason.message);
        await move(tx, r, 'REWORK', a.id, { at: now, data: { reworkCount: { increment: 1 } }, note: reason.value });
    },

    cancel: async (tx, r, a, body, now) => {
        const reason = validateReason(body.reason, 'เหตุผลที่ยกเลิก');
        if (!reason.ok) throw new HttpError(400, reason.message);
        await move(tx, r, 'CANCELLED', a.id, { at: now, note: reason.value });
        await closeWork(tx, r.id, null, now);
        await closeAssignments(tx, r.id, null, now);
    },

    // ---- team + time (B7) — the action handler already locked the request row ----
    join: async (tx, r, a, body, now) => {
        await tx.assignment.create({ data: { requestId: r.id, userId: a.id, role: 'HELPER', assignedById: a.id, joinedAt: now } });
    },

    addHelper: async (tx, r, a, body, now) => {
        const tech = await findTech(tx, body);
        if (r.memberIds.includes(tech.id)) throw new HttpError(400, 'ช่างคนนี้อยู่ในงานแล้ว');
        await tx.assignment.create({ data: { requestId: r.id, userId: tech.id, role: 'HELPER', assignedById: a.id, joinedAt: now } });
        return { event: { helper: tech } };
    },

    removeHelper: async (tx, r, a, body, now) => {
        const techId = parseInt(body.techId);
        if (!techId || !r.memberIds.includes(techId) || techId === r.primaryTechId) throw new HttpError(400, 'ไม่พบผู้ช่วยคนนี้ในงาน');
        await closeWork(tx, r.id, [techId], now);
        await closeAssignments(tx, r.id, [techId], now);
    },

    leave: async (tx, r, a, body, now) => {
        await closeWork(tx, r.id, [a.id], now);
        await closeAssignments(tx, r.id, [a.id], now);
    },

    startWork: (tx, r, a, body, now) => openWork(tx, r.id, a.id, now),

    stopWork: async (tx, r, a, body, now) => {
        if (!(await closeWork(tx, r.id, [a.id], now))) throw new HttpError(409, STALE);
    },

    priority: async (tx, r, a, body) => {
        if (!P.PRIORITIES.includes(body.priority)) throw new HttpError(400, 'Priority ไม่ถูกต้อง');
        if (body.priority === r.priority) return;
        const res = await tx.repairRequest.updateMany({ where: { id: r.id, status: { in: P.ACTIVE_STATUSES } }, data: { priority: body.priority } });
        if (res.count === 0) throw new HttpError(409, STALE);
        await logAudit(tx, { entityType: 'RepairRequest', entityId: r.id, action: 'update', actorId: a.id, changes: { priority: { from: r.priority, to: body.priority } } });
    },

    // Fix repair data after DONE (spec §6.2: Leader/Supervisor, always audited). Optimistic lock.
    editDone: async (tx, r, a, body) => {
        const v = await validateDoneInput(tx, r, body);
        const fields = Object.keys(v);
        const before = Object.fromEntries(fields.map((k) => [k, r[k] ?? null]));
        const res = await tx.repairRequest.updateMany({
            where: { id: r.id, status: { in: ['DONE', 'REWORK', 'CLOSED'] }, ...(body.updatedAt ? { updatedAt: new Date(body.updatedAt) } : {}) },
            data: v,
        });
        if (res.count === 0) throw new HttpError(409, 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่');
        const changes = diffFields(before, v);
        if (Array.isArray(body.parts)) {
            const old = await tx.repairPart.findMany({ where: { requestId: r.id, kind: 'USED' }, orderBy: { id: 'asc' }, select: PART_SELECT });
            const lines = await partLinesOf(tx, body.parts, old.map((p) => p.sparePartId).filter(Boolean));
            const from = partsText(old);
            const to = await linesText(tx, lines);
            if (from !== to) {
                await replaceUsed(tx, r.id, lines);
                changes.partsUsed = { from: from || null, to: to || null };
            }
        }
        await logAudit(tx, { entityType: 'RepairRequest', entityId: r.id, action: 'update', actorId: a.id, changes });
    },
};

function fail(res, e) {
    if (e instanceof HttpError) return res.status(e.status).send({ message: e.message, ...e.extra });
    // a filtered unique index (B7 team / WorkLog) caught a race the row locks didn't
    if (e?.code === 'P2002') return res.status(409).send({ message: STALE });
    return res.status(500).send({ message: e.message });
}

// The detail page's data (B9b…) — also the source of the B26 Excel export, so both show the same.
// Throws 404 when the actor may not see the request.
async function loadDetail(id, actor) {
    const r = await prisma.repairRequest.findUnique({ where: { id: parseInt(id) || 0 }, include: DETAIL_INCLUDE });
    if (!r) throw new HttpError(404, NOT_FOUND);
    const s = shape(r);
    if (!canView(s, actor)) throw new HttpError(404, NOT_FOUND);
    // live while open (to now), final once DONE; LINE_STOP counts as Downtime KPI (spec §15 #4).
    // Cancelled before any repair → no downtime (it would otherwise grow forever).
    const downtime =
        r.status === 'CANCELLED'
            ? null
            : { ...(await computeDowntime(prisma, r)), isFinal: !!r.lastDoneAt, countsAsDowntime: r.impact === 'LINE_STOP' };
    // Team incl. people who left (their man-hour stays, spec §7) + where I'm working now.
    const now = new Date();
    const [assignments, logs, mine] = await Promise.all([
        prisma.assignment.findMany({ where: { requestId: r.id }, include: { user: NAME, assignedBy: NAME } }),
        prisma.workLog.findMany({ where: { requestId: r.id }, orderBy: { startedAt: 'asc' }, select: WORK_LOG_SELECT }),
        prisma.workLog.findFirst({ where: { userId: actor.id, endedAt: null }, select: { requestId: true, startedAt: true, request: { select: { code: true } } } }),
    ]);
    const team = buildTeam(assignments, logs, now);
    const manHourMin = manMinutes(logs, now).totalMin;
    const myActiveWork = mine ? { requestId: mine.requestId, code: mine.request.code, startedAt: mine.startedAt } : null;
    // B9b: where the time went, KPI row, one history with team events (utils/repairTimeline)
    const segments = timeSeg(r, r.statusLogs, now);
    const timing = repairTiming(r, r.statusLogs, now);
    const timeline = buildTimeline(r, r.statusLogs, assignments);
    // B7c: every time block (badges autoCut / edited) + whether I may shorten them
    const workLogs = logs.map(({ editedBy, ...l }) => ({ ...l, editedByName: editedBy?.name ?? null }));
    const photoIds = await photoIdsOf([r.reportedById, s.primaryTech?.id, ...assignments.map((a) => a.userId)]); // B19 avatars
    return { ...s, photoIds, downtime, team, manHourMin, myActiveWork, segments, timing, timeline, workLogs, parts: partsView(r.parts, r.statusLogs), canEditLogs: canEditWorkLogs(actor), allowedActions: allowedActions(s, actor) };
}

module.exports = {
    // ?status=A,B &lineId= &mine=1 (reported by me or I'm in the job) &q= code/machine &page=
    list: async (req, res) => {
        try {
            const actor = actorOf(req);
            const where = listWhere(req, actor);
            const page = Math.max(0, parseInt(req.query.page) || 0);
            const [total, rows] = await Promise.all([
                prisma.repairRequest.count({ where }),
                prisma.repairRequest.findMany({ where, include: LIST_INCLUDE, orderBy: { reportedAt: 'desc' }, take: 50, skip: page * 50 }),
            ]);
            return res.send({ total, results: rows.map(shape) });
        } catch (e) {
            return fail(res, e);
        }
    },

    // Same filters as the list (B9c) → .xlsx, newest first, up to EXPORT_MAX rows.
    export: async (req, res) => {
        try {
            const actor = actorOf(req);
            const where = listWhere(req, actor);
            const total = await prisma.repairRequest.count({ where });
            if (total > EXPORT_MAX) throw new HttpError(400, `ข้อมูล ${total} ใบ เกิน ${EXPORT_MAX} ใบ — กรุณากรองช่วงวันที่ให้แคบลง`);
            const rows = await prisma.repairRequest.findMany({
                where,
                include: { ...LIST_INCLUDE, parts: { where: { kind: 'USED' }, orderBy: { id: 'asc' }, select: PART_SELECT }, department: { select: { code: true, name: true } }, causeCode: CODE, actionCode: CODE, actualComponent: COMP },
                orderBy: { reportedAt: 'desc' },
            });
            const now = new Date();
            const logs = rows.length ? await prisma.workLog.findMany({ where: { requestId: { in: rows.map((r) => r.id) } }, select: { requestId: true, userId: true, startedAt: true, endedAt: true } }) : [];
            const out = rows.map((r) => exportRow(shape(r), manMinutes(logs.filter((l) => l.requestId === r.id), now).totalMin, partsText(r.parts)));
            return sendExcel(res, 'repair_requests', EXPORT_COLUMNS, out);
        } catch (e) {
            return fail(res, e);
        }
    },

    get: async (req, res) => {
        try {
            return res.send({ result: await loadDetail(req.params.id, actorOf(req)) });
        } catch (e) {
            return fail(res, e);
        }
    },

    // B26 — the same request as an .xlsx (same visibility as the detail page)
    exportOne: async (req, res) => {
        try {
            const d = await loadDetail(req.params.id, actorOf(req));
            return sendExcelWorkbook(res, d.code, detailSheets(d));
        } catch (e) {
            return fail(res, e);
        }
    },

    // body = spec §6.3 fields + confirmDuplicate. Photos: POST /:id/attachment afterwards.
    create: async (req, res) => {
        try {
            const actor = actorOf(req);
            const input = validateReport(req.body);
            if (!input.ok) throw new HttpError(400, input.message);
            const v = input.value;
            const now = new Date();
            const S = await settings.load();

            const machine = await prisma.machine.findFirst({ where: { id: v.machineId, status: 'use' }, select: { id: true, lineId: true } });
            if (!machine) throw new HttpError(400, 'ไม่พบเครื่องจักร หรือถูกปิดใช้งาน');
            if (!(await activeComponentOf(prisma, v.reportedComponentId, machine.id))) throw new HttpError(400, 'จุดที่เสียต้องเป็น Component ของเครื่องนี้ที่ใช้งานอยู่');
            if (!(await activeCode(prisma, v.symptomCodeId, 'SYMPTOM'))) throw new HttpError(400, 'ไม่พบรหัสอาการ หรือถูกปิดใช้งาน');

            const created = await prisma.$transaction(async (tx) => {
                // Lock the machine row first (no-op UPDATE, no updatedAt bump) so two reports of
                // the same machine check "open requests" one after the other (READ COMMITTED).
                await tx.$executeRaw`UPDATE [dbo].[machines] SET [status] = [status] WHERE [id] = ${machine.id}`;
                const open = await tx.repairRequest.findMany({
                    where: { machineId: machine.id, status: { in: P.ACTIVE_STATUSES } },
                    select: { id: true, code: true, status: true, impact: true, reportedAt: true, symptomOther: true, symptomCode: { select: { name: true } } },
                    orderBy: { id: 'asc' },
                });
                const openStop = open.find((o) => o.impact === 'LINE_STOP');
                if (v.impact === 'LINE_STOP' && openStop) {
                    throw new HttpError(400, `เครื่องนี้มีใบ Line stop ค้างอยู่แล้ว (${openStop.code}) — Downtime จะซ้อนกัน`, { error: 'LINE_STOP_OPEN', openRequests: open });
                }
                if (open.length && req.body.confirmDuplicate !== true) {
                    throw new HttpError(409, 'เครื่องนี้มีใบแจ้งซ่อมค้างอยู่ ต้องการแจ้งเพิ่มหรือไม่', { error: 'DUPLICATE_OPEN', openRequests: open });
                }

                let prevDoneAt = null;
                if (v.impact === 'LINE_STOP') {
                    const prev = await tx.repairRequest.findFirst({
                        where: { machineId: machine.id, impact: 'LINE_STOP', lastDoneAt: { not: null } },
                        orderBy: { lastDoneAt: 'desc' },
                        select: { lastDoneAt: true },
                    });
                    prevDoneAt = prev?.lastDoneAt ?? null;
                }
                // B30 Job modify has no stop time — stamp it at the report time (never Downtime anyway)
                const st = v.impact === 'MODIFY' ? { ok: true, value: now } : validateStoppedAt(v.stoppedAt, { now, prevDoneAt, maxBackHours: S.STOPPED_AT_MAX_BACK_HOURS });
                if (!st.ok) throw new HttpError(400, st.message);

                const code = await nextCode(tx, now);
                const r = await tx.repairRequest.create({
                    data: {
                        code,
                        machineId: machine.id,
                        lineId: machine.lineId,
                        departmentId: actor.departmentId,
                        impact: v.impact,
                        priority: v.priority,
                        status: 'OPEN',
                        stoppedAt: st.value,
                        reportedAt: now,
                        reportedById: actor.id,
                        symptomCodeId: v.symptomCodeId,
                        symptomOther: v.symptomOther,
                        reportedComponentId: v.reportedComponentId,
                        detail: v.detail,
                    },
                });
                await tx.repairStatusLog.create({ data: { requestId: r.id, fromStatus: null, toStatus: 'OPEN', actorId: actor.id, at: now } });
                // B10: technicians + leaders (+ supervisors and a sound for a Line stop), same tx
                const [m, sym] = await Promise.all([
                    tx.machine.findUnique({ where: { id: machine.id }, select: { code: true } }),
                    v.symptomCodeId ? tx.failureCode.findUnique({ where: { id: v.symptomCodeId }, select: { name: true } }) : null,
                ]);
                const info = { ...r, machine: m, symptom: sym?.name ?? v.symptomOther ?? v.detail };
                await notify(tx, eventNotifications({ type: 'created', request: info }), { requestId: r.id, actorId: actor.id });
                return r;
            });
            return res.send({ message: 'success', result: { id: created.id, code: created.code } });
        } catch (e) {
            return fail(res, e);
        }
    },

    // body { action, ...action fields } — see ACTIONS.
    action: async (req, res) => {
        try {
            const actor = actorOf(req);
            const id = parseInt(req.params.id) || 0;
            const name = req.body.action;
            if (!ACTIONS[name]) throw new HttpError(400, 'ไม่รู้จักรายการนี้');
            const now = new Date();
            const stopped = await prisma.$transaction(async (tx) => {
                await lockRequest(tx, id); // before reading, so the team checks see the latest rows
                const r = await loadForAction(tx, id, actor);
                if (!allowedActions(r, actor).includes(name)) throw new HttpError(403, FORBIDDEN);
                const out = await ACTIONS[name](tx, r, actor, req.body, now);
                // B10 (spec §9.2): who hears about it — rules in utils/notifyRules, same tx
                const specs = eventNotifications({
                    type: name,
                    request: { ...r, symptom: r.symptomCode?.name ?? r.symptomOther ?? r.detail },
                    actorName: req.user.name ?? '',
                    teamIds: r.memberIds,
                    reason: String(req.body.reason ?? '').trim(),
                    ...(out?.event ?? {}),
                });
                await notify(tx, specs, { requestId: r.id, actorId: actor.id });
                return Array.isArray(out) ? out : [];
            });
            // stopped = codes of other requests whose WorkLog stopped because work started here
            return res.send({ message: 'success', stopped: Array.isArray(stopped) ? stopped : [] });
        } catch (e) {
            return fail(res, e);
        }
    },

    // B7c: PUT /api/repair/:id/work-log/:logId — shorten one WorkLog's end (forgotten "stop"). body { endedAt, note }. repair.assign,
    // any status (CLOSED too — it is usually spotted in the report). Locks the request row like the
    // actions; the write is conditional on the endedAt read here (the job / openWork elsewhere may
    // close an open log without this lock) → 409. Audited in the same tx.
    editWorkLog: async (req, res) => {
        try {
            const actor = actorOf(req);
            if (!canEditWorkLogs(actor)) throw new HttpError(403, FORBIDDEN);
            const id = parseInt(req.params.id) || 0;
            const logId = parseInt(req.params.logId) || 0;
            const now = new Date();
            await prisma.$transaction(async (tx) => {
                await lockRequest(tx, id);
                const r = await loadForAction(tx, id, actor);
                const log = await tx.workLog.findFirst({ where: { id: logId, requestId: r.id }, select: { id: true, userId: true, startedAt: true, endedAt: true, user: { select: { name: true } } } });
                if (!log) throw new HttpError(404, 'ไม่พบบันทึกเวลานี้');
                const input = validateEndEdit(log, req.body, now);
                if (!input.ok) throw new HttpError(400, input.message);
                const { endedAt, note } = input.value;
                const upd = await tx.workLog.updateMany({ where: { id: log.id, endedAt: log.endedAt }, data: { endedAt, editedAt: now, editedById: actor.id, editNote: note } });
                if (upd.count === 0) throw new HttpError(409, 'บันทึกเวลานี้ถูกเปลี่ยนโดยผู้อื่นแล้ว กรุณาโหลดใหม่');
                await logAudit(tx, {
                    entityType: 'WorkLog', entityId: log.id, action: 'update', actorId: actor.id,
                    changes: { request: { from: null, to: r.code }, technician: { from: null, to: log.user.name }, endedAt: { from: log.endedAt, to: endedAt }, note: { from: null, to: note } },
                });
            });
            return res.send({ message: 'success' });
        } catch (e) {
            return fail(res, e);
        }
    },

    // Technician queue (B8, spec §7): open = waiting for someone to take it (everyone active sees
    // the same queue), mine = jobs I'm in that still need me. Sorted by repairQueue. Each row
    // carries allowedActions (claim inline) and, for mine, my running WorkLog + my minutes.
    queue: async (req, res) => {
        try {
            const actor = actorOf(req);
            const now = new Date();
            const [open, mine] = await Promise.all([
                prisma.repairRequest.findMany({ where: { AND: [scopeWhere(actor), { status: 'OPEN' }] }, include: LIST_INCLUDE, take: 200 }),
                prisma.repairRequest.findMany({
                    where: { status: { in: QUEUE_MINE_STATUSES }, assignments: { some: { userId: actor.id, leftAt: null } } },
                    include: LIST_INCLUDE,
                }),
            ]);
            const logs = mine.length
                ? await prisma.workLog.findMany({ where: { userId: actor.id, requestId: { in: mine.map((r) => r.id) } }, select: { requestId: true, userId: true, startedAt: true, endedAt: true } })
                : [];
            const row = (r) => {
                const s = shape(r);
                return { ...s, allowedActions: allowedActions(s, actor) };
            };
            return res.send({
                open: sortQueue(open).map(row),
                mine: sortQueue(mine).map((r) => {
                    const my = logs.filter((l) => l.requestId === r.id);
                    return { ...row(r), myWorkingSince: my.find((l) => !l.endedAt)?.startedAt ?? null, myManMin: manMinutes(my, now).totalMin };
                }),
            });
        } catch (e) {
            return fail(res, e);
        }
    },

    // Line screen (B8, spec §10 #2) for one line: the lines I may pick (my department's, all
    // with view.all), machine tiles (utils/lineBoard), DONE requests waiting for the line, and
    // today's requests (still open, reported today or closed today — Bangkok day).
    lineBoard: async (req, res) => {
        try {
            const actor = actorOf(req);
            const all = actor.permissions.includes('repair.view.all');
            const mine = actorDeptIds(actor); // B25: lines of every department the actor looks after
            if (!all && !(actor.permissions.includes('repair.view.dept') && mine.length)) throw new HttpError(403, FORBIDDEN);
            const lines = await prisma.line.findMany({
                where: { status: 'use', ...(all ? {} : { departmentId: deptFilter(mine) }) },
                select: { id: true, code: true, name: true },
                orderBy: { code: 'asc' },
            });
            const line = lines.find((l) => l.id === parseInt(req.query.lineId)) ?? lines[0] ?? null;
            if (!line) return res.send({ lines, line: null, machines: [], awaitingConfirm: [], today: [] });

            const now = new Date();
            const today = new Date(now.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
            const day = bangkokDayRange(today, today).value;
            const machines = await prisma.machine.findMany({ where: { lineId: line.id, status: 'use' }, select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } });
            const [active, rows] = await Promise.all([
                // tiles: every unfinished request of these machines (whatever line it was reported on)
                prisma.repairRequest.findMany({
                    where: { machineId: { in: machines.map((m) => m.id) }, status: { in: P.ACTIVE_STATUSES } },
                    select: { id: true, machineId: true, impact: true, status: true, stoppedAt: true },
                }),
                prisma.repairRequest.findMany({
                    where: { lineId: line.id, OR: [{ status: { in: P.ACTIVE_STATUSES } }, { reportedAt: day }, { closedAt: day }] },
                    include: { ...LIST_INCLUDE, causeCode: CODE, actionCode: CODE },
                }),
            ]);
            const shaped = rows.map(shape);
            const open = sortQueue(shaped.filter((r) => P.ACTIVE_STATUSES.includes(r.status)));
            const finished = shaped.filter((r) => !P.ACTIVE_STATUSES.includes(r.status)).sort((a, b) => b.reportedAt - a.reportedAt);
            return res.send({
                lines,
                line,
                machines: machines.map((m) => ({ ...m, ...machineStatus(active.filter((r) => r.machineId === m.id)) })),
                awaitingConfirm: open.filter((r) => r.status === 'DONE').map((r) => ({ ...r, allowedActions: allowedActions(r, actor) })),
                today: [...open, ...finished],
            });
        } catch (e) {
            return fail(res, e);
        }
    },

    // Leader / supervisor board (B9, spec §10 #6): summary tiles, 4 status columns (queue order,
    // each card with allowedActions for assign / transfer), and every technician's load.
    board: async (req, res) => {
        try {
            const actor = actorOf(req);
            const now = new Date();
            const S = await settings.load();
            const [rows, techs, logs] = await Promise.all([
                prisma.repairRequest.findMany({ where: { status: { in: BOARD_STATUSES } }, include: LIST_INCLUDE }),
                prisma.user.findMany({
                    where: { status: 'use', roles: { some: { role: { status: 'use', permissions: { some: { permission: { code: 'repair.work' } } } } } } },
                    select: { id: true, name: true, employeeCode: true, roles: { select: { role: { select: { name: true } } } } },
                }),
                prisma.workLog.findMany({ where: { endedAt: null }, select: { userId: true, requestId: true, request: { select: { code: true } } } }),
            ]);
            // jobs a technician still holds = open assignments on requests that still need them (not DONE)
            const memberships = rows
                .filter((r) => r.status !== 'DONE')
                .flatMap((r) => r.assignments.map((a) => ({ userId: a.userId, requestId: r.id, role: a.role })));
            const cards = rows.map((r) => {
                const s = shape(r);
                return { ...s, allowedActions: allowedActions(s, actor) };
            });
            const photoIds = await photoIdsOf([...techs.map((u) => u.id), ...rows.flatMap((r) => r.assignments.map((a) => a.userId))]); // B19
            return res.send({
                photoIds,
                escalateMin: S.ESCALATE_OPEN_MIN,
                summary: boardSummary(cards, now, S.ESCALATE_OPEN_MIN),
                columns: boardColumns(cards),
                technicians: techLoad(
                    techs.map((u) => ({ id: u.id, name: u.name, employeeCode: u.employeeCode, role: u.roles[0]?.role.name ?? null })),
                    memberships,
                    logs.map((l) => ({ userId: l.userId, requestId: l.requestId, code: l.request.code }))
                ),
            });
        } catch (e) {
            return fail(res, e);
        }
    },

    // Users who can work a job (assign picker).
    technicians: async (req, res) => {
        try {
            const rows = await prisma.user.findMany({
                where: { status: 'use', roles: { some: { role: { status: 'use', permissions: { some: { permission: { code: 'repair.work' } } } } } } },
                select: { id: true, name: true, employeeCode: true },
                orderBy: { name: 'asc' },
            });
            return res.send({ results: rows });
        } catch (e) {
            return fail(res, e);
        }
    },

    // multipart: field "photos" (1..n), ?stage=REPORT|DONE. REPORT = the reporter while the
    // request is still OPEN/ASSIGNED; DONE = the primary technician once IN_PROGRESS/DONE.
    upload: async (req, res) => {
        try {
            const actor = actorOf(req);
            const r = await loadForAction(prisma, parseInt(req.params.id) || 0, actor);
            const stage = req.query.stage === 'DONE' ? 'DONE' : 'REPORT';
            const mayUpload =
                stage === 'REPORT'
                    ? r.reportedById === actor.id && ['OPEN', 'ASSIGNED'].includes(r.status)
                    : r.primaryTechId === actor.id && ['IN_PROGRESS', 'DONE'].includes(r.status);
            if (!mayUpload) throw new HttpError(403, FORBIDDEN);

            const raw = req.files?.photos;
            const files = raw ? (Array.isArray(raw) ? raw : [raw]) : [];
            if (!files.length) throw new HttpError(400, 'กรุณาเลือกรูป');
            const already = await prisma.attachment.count({ where: { requestId: r.id, stage } });
            if (already + files.length > P.MAX_PHOTOS_PER_STAGE) throw new HttpError(400, `แนบรูปได้ไม่เกิน ${P.MAX_PHOTOS_PER_STAGE} รูปต่อขั้น`);
            if (files.some((f) => !/^image\//.test(f.mimetype) || f.size > 15 * 1024 * 1024)) throw new HttpError(400, 'รองรับเฉพาะไฟล์รูป ขนาดไม่เกิน 15 MB');

            const saved = [];
            for (const f of files) {
                let rel;
                try {
                    rel = await savePhoto(f.data, `repairs/${r.code.slice(3, 7)}/${r.code}`); // sharp re-encodes → rejects non-images
                } catch {
                    throw new HttpError(400, `อ่านรูป ${f.name} ไม่ได้`);
                }
                saved.push(await prisma.attachment.create({ data: { requestId: r.id, stage, path: rel, uploadedById: actor.id }, select: { id: true, stage: true } }));
            }
            return res.send({ message: 'success', results: saved });
        } catch (e) {
            return fail(res, e);
        }
    },

    // Streams a photo to whoever can see the request.
    attachment: async (req, res) => {
        try {
            const actor = actorOf(req);
            const a = await prisma.attachment.findUnique({ where: { id: parseInt(req.params.id) || 0 } });
            if (!a) throw new HttpError(404, 'ไม่พบไฟล์');
            await loadForAction(prisma, a.requestId, actor);
            return res.sendFile(getFullPath(a.path), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' } });
        } catch (e) {
            return fail(res, e);
        }
    },
};
