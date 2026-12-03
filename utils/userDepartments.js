// B25 (user 2026-12-03) — a user acts for their home department (users.departmentId, stamped on a
// repair at report time) plus the extra ones they look after (user_departments). Every "my department"
// rule — see / confirm / rework / cancel / line page / report / line-lead notifications — uses the set.
// The set travels in the access token as `departmentIds` (≤15 min to take effect, like roles).

const MAX_EXTRA = 50;
const isId = (n) => Number.isInteger(n) && n > 0;

/** home + extra → unique ids, home first. */
function deptIdsOf(homeId, extraIds = []) {
    return [...new Set([homeId, ...extraIds].filter(isId))];
}

/** The actor's departments. A token issued before B25 has no departmentIds → just the home one. */
function actorDeptIds(actor) {
    if (Array.isArray(actor.departmentIds)) return actor.departmentIds;
    return isId(actor.departmentId) ? [actor.departmentId] : [];
}

/** Does `deptId` belong to the actor? A row without a department never does. */
function inMyDepts(actor, deptId) {
    return deptId != null && actorDeptIds(actor).includes(deptId);
}

/** Prisma value for a departmentId column: one id as is, several as { in }. Caller checks ids.length. */
function deptFilter(ids) {
    return ids.length === 1 ? ids[0] : { in: ids };
}

/** body.extraDepartmentIds (user create / update) → { ok, value: number[] | null (not sent = keep) }. */
function parseExtraDepartmentIds(raw, homeId) {
    if (raw === undefined) return { ok: true, value: null };
    if (!Array.isArray(raw) || raw.length > MAX_EXTRA) return { ok: false, message: 'แผนกที่ดูแลเพิ่มไม่ถูกต้อง' };
    const ids = raw.map((v) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v));
    if (!ids.every(isId)) return { ok: false, message: 'แผนกที่ดูแลเพิ่มไม่ถูกต้อง' };
    return { ok: true, value: [...new Set(ids)].filter((id) => id !== homeId) };
}

module.exports = { deptIdsOf, actorDeptIds, inMyDepts, deptFilter, parseExtraDepartmentIds };
