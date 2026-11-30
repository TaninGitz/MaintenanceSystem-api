// B18 mock data (dev only) — the story of one repair request, pure. `simulate` replays steps with the
// SAME rules as the app: status moves from repairFlow.ACTION_TARGET; WorkLogs as RepairController
// (start / resume open the actor's log, startWork opens a helper's, hold / done / cancel close
// everyone's); auto-close = system DONE → CLOSED. prisma/seed-mock.js writes the result to the DB.
const { ACTION_TARGET } = require('./repairFlow');

// Small seeded RNG → the same mock data on every run.
function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const rint = (rng, a, b) => a + Math.floor(rng() * (b - a + 1));
const chance = (rng, p) => rng() < p;
const pick = (rng, xs) => xs[Math.floor(rng() * xs.length)];

// steps = [{ action, at: Date, actor, note? }, …] — the first is { action: 'report' }.
function simulate(steps) {
    const out = { status: null, statusLogs: [], assignments: [], workLogs: [], firstAssignedAt: null, lastDoneAt: null, closedAt: null, closedBy: null, autoClosed: false, reworkCount: 0, holdReason: null };
    const closeLogs = (at, user = null) => out.workLogs.filter((w) => !w.endedAt && (!user || w.user === user)).forEach((w) => (w.endedAt = at));
    const openLog = (user, at) => {
        if (out.workLogs.some((w) => !w.endedAt && w.user === user)) return;
        out.workLogs.push({ user, startedAt: at, endedAt: null });
    };
    const move = (step, to) => {
        out.statusLogs.push({ action: step.action, from: out.status, to, actor: step.actor ?? null, at: step.at, note: step.note ?? null });
        out.status = to;
    };
    let last = null;
    for (const step of steps) {
        if (last && step.at < last) throw new Error(`time goes backwards at ${step.action}`);
        last = step.at;
        if (step.action === 'report') {
            if (out.status) throw new Error('report must be first');
            move(step, 'OPEN');
            continue;
        }
        const rule = step.action === 'autoClose' ? ACTION_TARGET.confirm : ACTION_TARGET[step.action];
        if (!rule) throw new Error(`unknown action ${step.action}`);
        if (!rule.from.includes(out.status)) throw new Error(`${step.action} not allowed from ${out.status}`);
        switch (step.action) {
            case 'claim':
                move(step, 'ASSIGNED');
                out.firstAssignedAt ??= step.at;
                out.assignments.push({ user: step.actor, role: 'PRIMARY', joinedAt: step.at, leftAt: null });
                break;
            case 'start':
            case 'resume':
                move(step, 'IN_PROGRESS');
                out.holdReason = null;
                openLog(step.actor, step.at);
                break;
            case 'join':
                out.assignments.push({ user: step.actor, role: 'HELPER', joinedAt: step.at, leftAt: null });
                break;
            case 'startWork':
                openLog(step.actor, step.at);
                break;
            case 'stopWork':
                closeLogs(step.at, step.actor);
                break;
            case 'hold':
                move(step, 'ON_HOLD');
                out.holdReason = step.note ?? null;
                closeLogs(step.at);
                break;
            case 'done':
                move(step, 'DONE');
                out.lastDoneAt = step.at;
                closeLogs(step.at);
                break;
            case 'rework':
                move(step, 'REWORK');
                out.reworkCount++;
                break;
            case 'confirm':
            case 'autoClose':
                move({ ...step, actor: step.action === 'autoClose' ? null : step.actor }, 'CLOSED');
                out.closedAt = step.at;
                out.closedBy = step.action === 'autoClose' ? null : step.actor;
                out.autoClosed = step.action === 'autoClose';
                break;
            case 'cancel':
                move(step, 'CANCELLED');
                closeLogs(step.at);
                out.assignments.filter((a) => !a.leftAt).forEach((a) => (a.leftAt = step.at));
                break;
            default:
                throw new Error(`action ${step.action} not simulated`);
        }
    }
    return out;
}

// A finished story (CLOSED / CANCELLED) starting at reportedAt. people = { reporter, primary,
// helper, confirmer, leader }. steps[0] also carries stoppedAt (before the report).
const HOLD_NOTES = ['รออะไหล่ — สั่งซื้อแล้ว', 'รอผู้รับเหมาภายนอก', 'รออะไหล่จากคลังกลาง', 'รอซีลชุดใหม่'];
const REWORK_NOTES = ['ยังมีอาการเดิม', 'กลับมาเป็นอีกหลังเดินเครื่อง 30 นาที', 'เสียงยังดังอยู่'];
const CANCEL_NOTES = ['แจ้งซ้ำกับใบเดิม', 'ผู้ใช้แก้ไขเองได้แล้ว', 'แจ้งผิดเครื่อง'];

function historicalPlan(rng, reportedAt, impact, people) {
    const lineStop = impact === 'LINE_STOP';
    const t = (min) => new Date(reportedAt.getTime() + min * 60000);
    let now = 0;
    const steps = [{ action: 'report', at: t(0), actor: people.reporter, stoppedAt: t(-(lineStop ? rint(rng, 1, 6) : rint(rng, 5, 60))) }];
    const add = (action, minutes, actor, note) => {
        now += minutes;
        steps.push({ action, at: t(now), actor, ...(note ? { note } : {}) });
    };
    if (chance(rng, 0.04)) {
        add('cancel', rint(rng, 3, 30), people.reporter, pick(rng, CANCEL_NOTES));
        return steps;
    }
    add('claim', lineStop ? rint(rng, 1, 9) : rint(rng, 4, 35), people.primary);
    add('start', rint(rng, 2, 15), people.primary);
    const withHelper = people.helper && chance(rng, 0.25);
    if (withHelper) {
        add('join', rint(rng, 5, 25), people.helper);
        add('startWork', 1, people.helper);
    }
    if (chance(rng, 0.15)) {
        add('hold', rint(rng, 15, 60), people.primary, pick(rng, HOLD_NOTES));
        add('resume', rint(rng, 120, 1800), people.primary);
        if (withHelper) add('startWork', rint(rng, 2, 10), people.helper);
    }
    add('done', lineStop ? rint(rng, 20, 150) : rint(rng, 25, 240), people.primary);
    if (chance(rng, 0.08)) {
        add('rework', rint(rng, 20, 90), people.confirmer, pick(rng, REWORK_NOTES));
        add('start', rint(rng, 5, 30), people.primary);
        add('done', rint(rng, 20, 80), people.primary);
    }
    if (chance(rng, 0.1)) add('autoClose', rint(rng, 12 * 60, 14 * 60));
    else add('confirm', rint(rng, 10, 150), people.confirmer);
    return steps;
}

module.exports = { mulberry32, rint, chance, pick, simulate, historicalPlan };
