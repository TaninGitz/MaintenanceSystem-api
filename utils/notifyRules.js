// Who is notified about what (B10, spec §9.2 / §9.3). Pure — returns recipient SPECS; the
// notifier (utils/notifier) turns them into user ids and leaves the actor out.
//
// to = { roles: [...] }      every active user with that role
//    | { userIds: [...] }    those users
//    | { deptLeads: deptId } REQUESTER_LEAD users of that department
// request = { id, code, impact, reportedById, departmentId, lineDepartmentId, machine: { code }, symptom }

const n = (to, type, title, body, sound = false) => ({ to, type, title, body, sound });

function eventNotifications(e) {
    const r = e.request;
    const m = r.machine?.code ?? '';
    switch (e.type) {
        case 'created': {
            const stop = r.impact === 'LINE_STOP';
            const roles = stop ? ['TECHNICIAN', 'LEADER', 'SUPERVISOR'] : ['TECHNICIAN', 'LEADER'];
            return [n({ roles }, stop ? 'NEW_LINE_STOP' : 'NEW', stop ? `เครื่องหยุด ${m}` : `งานใหม่ ${m}`, `${r.code} · ${r.symptom ?? ''}`, stop)];
        }
        case 'claim':
            return [n({ userIds: [r.reportedById] }, 'TAKEN', `มีคนรับงาน ${r.code} แล้ว`, `${e.actorName} · ${m}`)];
        case 'assign': {
            const out = [n({ userIds: [e.newPrimary.id] }, 'ASSIGNED_TO_YOU', e.wasOpen ? `ได้รับมอบหมายงาน ${m}` : `ได้รับโอนงาน ${m}`, `${r.code} · คุณเป็นช่างหลัก`)];
            if (e.wasOpen) out.push(n({ userIds: [r.reportedById] }, 'TAKEN', `มีคนรับงาน ${r.code} แล้ว`, `${e.newPrimary.name} · ${m}`));
            else if (e.oldPrimary)
                out.push(
                    e.keptAsHelper
                        ? n({ userIds: [e.oldPrimary.id] }, 'NOW_HELPER', `${r.code} เปลี่ยนช่างหลัก`, `${e.newPrimary.name} เป็นช่างหลัก · คุณอยู่ต่อเป็นผู้ช่วย`)
                        : n({ userIds: [e.oldPrimary.id] }, 'TRANSFERRED_OUT', `งาน ${r.code} ถูกโอนออก`, `โอนให้ ${e.newPrimary.name} · ${m}`)
                );
            return out;
        }
        case 'addHelper':
            return [n({ userIds: [e.helper.id] }, 'HELPER_ADDED', `ถูกเพิ่มเป็นผู้ช่วย ${m}`, r.code)];
        case 'done':
            return [r.reportedById != null ? { userIds: [r.reportedById] } : null, ...confirmLeads(r)].filter(Boolean).map((to) => n(to, 'DONE', `ซ่อมเสร็จ ${m} — รอยืนยัน`, r.code));
        case 'rework':
            return [n({ userIds: e.teamIds }, 'REWORK', `ถูกตีกลับ ${m}`, `${r.code} · ${e.reason}`), n({ roles: ['LEADER'] }, 'REWORK', `ถูกตีกลับ ${m}`, `${r.code} · ${e.reason}`)];
        case 'hold':
            return [n({ userIds: [r.reportedById] }, 'HOLD', `รออะไหล่ ${m}`, `${r.code} · ${e.reason}`), n({ roles: ['LEADER'] }, 'HOLD', `รออะไหล่ ${m}`, `${r.code} · ${e.reason}`)];
        case 'cancel':
            return e.teamIds.length ? [n({ userIds: e.teamIds }, 'CANCELLED', `ยกเลิกใบแจ้ง ${r.code}`, `${m} · ${e.reason}`)] : [];
        default:
            return []; // start / resume / join / leave / work time … — nobody else needs a ping
    }
}

// §9.3: OPEN for more than X → leader (level 1), more than Y → supervisor (level 2); a Line stop
// past X goes to the supervisor at once. On a day the line is off only Line stops escalate (user
// 2026-11-21). X / Y = S.ESCALATE_OPEN_MIN / S.ESCALATE_SUP_MIN (system settings, B12d). Returns the level to store and the roles to notify for the levels crossed.
function escalationStep(r, now, S, lineOffToday) {
    const cur = r.escalationLevel ?? 0;
    if (r.status !== 'OPEN') return { level: cur, notify: [] };
    const stop = r.impact === 'LINE_STOP';
    if (lineOffToday && !stop) return { level: cur, notify: [] };
    const age = (now.getTime() - new Date(r.reportedAt).getTime()) / 60000;
    const target = age > S.ESCALATE_SUP_MIN || (stop && age > S.ESCALATE_OPEN_MIN) ? 2 : age > S.ESCALATE_OPEN_MIN ? 1 : 0;
    if (target <= cur) return { level: cur, notify: [] };
    const notify = [];
    if (cur < 1) notify.push('LEADER');
    if (target === 2) notify.push('SUPERVISOR');
    return { level: target, notify };
}

// DONE and nobody confirmed for `hours` since the repair (or since the last reminder).
function reminderDue(r, now, hours) {
    if (r.status !== 'DONE' || !r.lastDoneAt) return false;
    const since = new Date(r.confirmRemindedAt ?? r.lastDoneAt).getTime();
    return now.getTime() - since >= hours * 3600 * 1000;
}

// workingMin = minutes since the last DONE that fall on the line's working days (spec §15 #11).
const autoCloseDue = (workingMin, hours) => workingMin >= hours * 60;

// Who may confirm / rework a DONE request (repairFlow B8c) as recipient specs: REQ_LEAD of the
// reporting department + of the department owning the line (lineDepartmentId), each once.
function confirmLeads(r) {
    return [...new Set([r.departmentId, r.lineDepartmentId].filter((d) => d != null))].map((d) => ({ deptLeads: d }));
}

module.exports = { eventNotifications, escalationStep, reminderDue, autoCloseDue, confirmLeads };
