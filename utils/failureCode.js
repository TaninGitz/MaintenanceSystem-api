const { validateCodeName } = require('./masterInput');

// Failure code master (B4c, spec §5.2 — ISO 14224 style).
// * group is fixed after create: a repair request that stored it as a SYMPTOM must not
//   silently turn into a CAUSE.
// * No links to a component type = general code, offered for every component.
// * Links to a soft-deleted type are kept and still count as "bound" — otherwise deleting
//   a type would push its specialised codes into every dropdown.
const GROUPS = ['SYMPTOM', 'CAUSE', 'ACTION'];

function validateFailureCodeInput(body, { create }) {
    const base = validateCodeName(body);
    if (!base.ok) return base;

    const value = { ...base.value };
    if (create) {
        if (!GROUPS.includes(body.group)) return { ok: false, message: 'กรุณาเลือกกลุ่ม (อาการ / สาเหตุ / การแก้ไข)' };
        value.group = body.group;
    }

    const raw = body.componentTypeIds ?? [];
    if (!Array.isArray(raw)) return { ok: false, message: 'ประเภท Component ไม่ถูกต้อง' };
    const ids = [];
    for (const x of raw) {
        const n = typeof x === 'string' && /^\d+$/.test(x) ? Number(x) : x;
        if (!Number.isInteger(n) || n <= 0) return { ok: false, message: 'ประเภท Component ไม่ถูกต้อง' };
        if (!ids.includes(n)) ids.push(n);
    }
    value.componentTypeIds = ids;
    return { ok: true, value };
}

// Options for one dropdown: active codes of the group that are general or bound to the
// component's type. No type (no component picked yet / group row) → general only.
function pickOptions(codes, { group, componentTypeId = null }) {
    return codes
        .filter((c) => c.status === 'use' && c.group === group)
        .filter((c) => c.componentTypeIds.length === 0 || (componentTypeId != null && c.componentTypeIds.includes(componentTypeId)))
        .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

module.exports = { GROUPS, validateFailureCodeInput, pickOptions };
