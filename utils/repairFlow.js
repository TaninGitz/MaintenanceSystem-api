// Repair request workflow rules (B6, spec §6–§8). Pure — the API guards every action with
// allowedActions() and sends the list to the UI, so the buttons and the server agree.
//
// request = { status, reportedById, departmentId, primaryTechId, memberIds, workingIds }
//            departmentId = the reporter's department at report time (whose REQUESTER_LEAD
//            confirms/reworks) · memberIds = everyone currently in the job (primary + helpers,
//            B7) · workingIds = people with an open WorkLog on it
// actor   = { id, departmentId, departmentIds?, permissions: string[] | Set }   (req.user → actorOf)
const { inMyDepts } = require('./userDepartments');
const P = require('./repairPolicy');

const TEAM_STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'REWORK'];

const ACTION_TARGET = {
    claim: { from: ['OPEN'], to: 'ASSIGNED' }, // first technician to take it = primary
    assign: { from: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'REWORK'], to: null }, // OPEN → ASSIGNED, else only the primary changes
    start: { from: ['ASSIGNED', 'REWORK'], to: 'IN_PROGRESS' },
    hold: { from: ['IN_PROGRESS'], to: 'ON_HOLD' },
    resume: { from: ['ON_HOLD'], to: 'IN_PROGRESS' },
    done: { from: ['IN_PROGRESS'], to: 'DONE' },
    confirm: { from: ['DONE'], to: 'CLOSED' },
    rework: { from: ['DONE'], to: 'REWORK' },
    cancel: { from: ['OPEN', 'ASSIGNED'], to: 'CANCELLED' },
    editDone: { from: ['DONE', 'REWORK', 'CLOSED'], to: null }, // fix repair data afterwards (audited)
    priority: { from: P.ACTIVE_STATUSES, to: null },
    // B7 team + time (no status change). WorkLogs are only open while IN_PROGRESS.
    join: { from: TEAM_STATUSES, to: null }, // a technician joins as a helper
    addHelper: { from: TEAM_STATUSES, to: null },
    removeHelper: { from: TEAM_STATUSES, to: null },
    leave: { from: TEAM_STATUSES, to: null }, // a helper leaves (the primary is transferred instead)
    startWork: { from: ['IN_PROGRESS'], to: null }, // open my WorkLog (stops my work elsewhere)
    stopWork: { from: ['IN_PROGRESS'], to: null },
};

const has = (actor, code) => (actor.permissions instanceof Set ? actor.permissions.has(code) : (actor.permissions ?? []).includes(code));
// B25: "my department" = home + the departments the actor looks after (token departmentIds)
const sameDept = (r, actor) => inMyDepts(actor, r.departmentId);
// request.lineDepartmentId = the department owning the request's line (now, not a snapshot)
const lineOfMyDept = (r, actor) => inMyDepts(actor, r.lineDepartmentId);
// B8c (user 2026-11-23): the reporting department's lead OR the line owner's lead accepts the machine
const confirmer = (r, a) => has(a, 'repair.confirm') && (sameDept(r, a) || lineOfMyDept(r, a));

const inJob = (r, a) => (r.memberIds ?? []).includes(a.id);
const isPrimary = (r, a) => r.primaryTechId === a.id;
const working = (r, a) => (r.workingIds ?? []).includes(a.id);
const hasHelper = (r) => (r.memberIds ?? []).some((id) => id !== r.primaryTechId);

// Who may do what (spec §6.2 / §7). "ช่างที่อยู่ในงาน" = primary or helper (memberIds).
const RULES = {
    claim: (r, a) => has(a, 'repair.work'),
    assign: (r, a) => has(a, 'repair.assign'),
    start: (r, a) => has(a, 'repair.work') && inJob(r, a),
    hold: (r, a) => has(a, 'repair.work') && isPrimary(r, a),
    resume: (r, a) => has(a, 'repair.work') && inJob(r, a),
    done: (r, a) => has(a, 'repair.work') && isPrimary(r, a),
    confirm: confirmer,
    rework: confirmer,
    // cancel stays with the reporting department (B8c, user 2026-11-23)
    cancel: (r, a) =>
        has(a, 'repair.cancel.any') ||
        (has(a, 'repair.cancel.dept') && sameDept(r, a)) ||
        (has(a, 'repair.cancel.own') && r.reportedById === a.id),
    editDone: (r, a) => has(a, 'repair.edit_done'),
    priority: (r, a) => has(a, 'repair.priority'),
    join: (r, a) => has(a, 'repair.work') && !inJob(r, a),
    addHelper: (r, a) => has(a, 'repair.assign') || (has(a, 'repair.work') && isPrimary(r, a)),
    removeHelper: (r, a) => hasHelper(r) && (has(a, 'repair.assign') || (has(a, 'repair.work') && isPrimary(r, a))),
    leave: (r, a) => inJob(r, a) && !isPrimary(r, a),
    startWork: (r, a) => has(a, 'repair.work') && inJob(r, a) && !working(r, a),
    stopWork: (r, a) => working(r, a),
};

function allowedActions(request, actor) {
    return Object.keys(ACTION_TARGET).filter((k) => ACTION_TARGET[k].from.includes(request.status) && RULES[k](request, actor));
}

// view.dept = requests reported by my department OR on a line my department owns (B8 line
// screen, user 2026-11-21). Confirm / rework follow the same two departments since B8c.

function canView(request, actor) {
    return (
        has(actor, 'repair.view.all') ||
        (has(actor, 'repair.view.dept') && (sameDept(request, actor) || lineOfMyDept(request, actor))) ||
        request.reportedById === actor.id
    );
}

const PRIORITY_BY_IMPACT = { LINE_STOP: 'URGENT', QUALITY: 'HIGH', ABNORMAL: 'NORMAL', MODIFY: 'NORMAL' };
const defaultPriority = (impact) => PRIORITY_BY_IMPACT[impact];

// Bangkok (+07:00) year-month of an instant → 'YYMM'.
function yymmOf(date) {
    const local = new Date(date.getTime() + 7 * 3600 * 1000).toISOString();
    return local.slice(2, 4) + local.slice(5, 7);
}
const requestCode = (yymm, n) => `MR-${yymm}-${String(n).padStart(4, '0')}`;

// maxBackHours = system setting STOPPED_AT_MAX_BACK_HOURS (B12d, utils/settingDefs).
function validateStoppedAt(raw, { now, prevDoneAt = null, maxBackHours }) {
    if (!Number.isInteger(maxBackHours)) throw new Error('validateStoppedAt needs maxBackHours');
    const t = raw instanceof Date ? raw : typeof raw === 'string' ? new Date(raw) : new Date(NaN);
    if (Number.isNaN(t.getTime())) return { ok: false, message: 'เวลาเครื่องหยุดไม่ถูกต้อง' };
    if (t.getTime() > now.getTime() + P.CLOCK_SKEW_MS) return { ok: false, message: 'เวลาเครื่องหยุดต้องไม่เป็นเวลาในอนาคต' };
    let value = t.getTime() > now.getTime() ? new Date(now) : t;
    // The form's datetime-local has minute precision: "11:14" right after a DONE at 11:14:25 is
    // the same moment to the user → start the new downtime at that DONE (still no overlap).
    if (prevDoneAt && value.getTime() < prevDoneAt.getTime() && prevDoneAt.getTime() - value.getTime() < 60 * 1000) {
        value = new Date(prevDoneAt);
    }
    if (now.getTime() - value.getTime() > maxBackHours * 3600 * 1000) {
        return { ok: false, message: `เวลาเครื่องหยุดย้อนได้ไม่เกิน ${maxBackHours} ชม.` };
    }
    if (prevDoneAt && value.getTime() < prevDoneAt.getTime()) {
        const hhmm = new Date(prevDoneAt.getTime() + 7 * 3600 * 1000).toISOString().slice(11, 16);
        return { ok: false, message: `ห้ามก่อนเวลาซ่อมเสร็จของใบก่อนหน้าบนเครื่องนี้ (${hhmm} น.)` };
    }
    return { ok: true, value };
}

const posInt = (v) => {
    const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    return Number.isInteger(n) && n > 0 ? n : null;
};
const text = (v) => (typeof v === 'string' ? v.trim() : '');

// code OR "อื่นๆ" free text; the code wins when both are sent.
function codeOrOther(body, codeKey, otherKey, label) {
    const code = posInt(body?.[codeKey]);
    if (code) return { ok: true, value: { [codeKey]: code, [otherKey]: null } };
    const other = text(body?.[otherKey]);
    if (!other) return { ok: false, message: `กรุณาเลือก${label} หรือพิมพ์ในช่องอื่นๆ` };
    if (other.length > P.TEXT_OTHER_MAX) return { ok: false, message: `${label}ต้องไม่เกิน ${P.TEXT_OTHER_MAX} ตัวอักษร` };
    return { ok: true, value: { [codeKey]: null, [otherKey]: other } };
}

function longText(v, label) {
    const s = text(v);
    if (s.length > P.TEXT_LONG_MAX) return { ok: false, message: `${label}ต้องไม่เกิน ${P.TEXT_LONG_MAX} ตัวอักษร` };
    return { ok: true, value: s || null };
}

// stoppedAt is passed through raw — check it with validateStoppedAt (needs now + DB data).
function validateReport(body) {
    const machineId = posInt(body?.machineId);
    if (!machineId) return { ok: false, message: 'กรุณาเลือกเครื่องจักร' };
    if (!P.IMPACTS.includes(body.impact)) return { ok: false, message: 'กรุณาเลือกผลกระทบ' };
    if (body.impact === 'MODIFY') return validateModifyReport(body, machineId);
    const symptom = codeOrOther(body, 'symptomCodeId', 'symptomOther', 'อาการ');
    if (!symptom.ok) return symptom;
    const detail = longText(body.detail, 'รายละเอียด');
    if (!detail.ok) return detail;
    return {
        ok: true,
        value: {
            machineId,
            impact: body.impact,
            priority: defaultPriority(body.impact),
            stoppedAt: body.stoppedAt,
            ...symptom.value,
            reportedComponentId: posInt(body.reportedComponentId),
            detail: detail.value,
        },
    };
}

// B30 Job modify: no symptom and no stop time (the server stamps stoppedAt = reportedAt), the job
// detail is required instead.
function validateModifyReport(body, machineId) {
    const detail = longText(body.detail, 'รายละเอียด');
    if (!detail.ok) return detail;
    if (!detail.value) return { ok: false, message: 'กรุณาระบุรายละเอียดงานที่ต้องการให้ทำ' };
    return {
        ok: true,
        value: { machineId, impact: 'MODIFY', priority: defaultPriority('MODIFY'), stoppedAt: null, symptomCodeId: null, symptomOther: null, reportedComponentId: posInt(body.reportedComponentId), detail: detail.value },
    };
}

// B30 Job modify: only "what was done" (kept in actionOther); the component is optional.
function validateModifyDone(body) {
    const done = text(body?.actionOther);
    if (!done) return { ok: false, message: 'กรุณาระบุสิ่งที่ทำ' };
    if (done.length > P.TEXT_OTHER_MAX) return { ok: false, message: `สิ่งที่ทำต้องไม่เกิน ${P.TEXT_OTHER_MAX} ตัวอักษร` };
    return { ok: true, value: { actualComponentId: posInt(body.actualComponentId), causeCodeId: null, causeOther: null, actionCodeId: null, actionOther: done, prevention: null } };
}

// impact = the request's impact (MODIFY has its own rule).
function validateDone(body, impact) {
    if (impact === 'MODIFY') return validateModifyDone(body);
    const actualComponentId = posInt(body?.actualComponentId);
    if (!actualComponentId) return { ok: false, message: 'กรุณาเลือกจุดเสียจริง' };
    const cause = codeOrOther(body, 'causeCodeId', 'causeOther', 'สาเหตุ');
    if (!cause.ok) return cause;
    const action = codeOrOther(body, 'actionCodeId', 'actionOther', 'การแก้ไข');
    if (!action.ok) return action;
    const prevention = longText(body.prevention, 'มาตรการป้องกัน');
    if (!prevention.ok) return prevention;
    return { ok: true, value: { actualComponentId, ...cause.value, ...action.value, prevention: prevention.value } };
}

// Required reason (cancel / hold / rework).
function validateReason(v, label) {
    const s = text(v);
    if (!s) return { ok: false, message: `กรุณาระบุ${label}` };
    if (s.length > P.TEXT_LONG_MAX) return { ok: false, message: `${label}ต้องไม่เกิน ${P.TEXT_LONG_MAX} ตัวอักษร` };
    return { ok: true, value: s };
}

module.exports = {
    ACTION_TARGET,
    allowedActions,
    canView,
    defaultPriority,
    yymmOf,
    requestCode,
    validateStoppedAt,
    validateReport,
    validateDone,
    validateReason,
};
