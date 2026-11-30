// Spare part master (B13a, spec §5.3): a reference list (code, name, unit) — no stock (spec §2; P3).
// * Codes are permanent (deactivate, never delete — repair requests will reference them in B13b) and
//   unique across active + inactive (SQL Server compares them case-insensitively).
// * Links to component types work like failure codes (utils/failureCode): none = general part.
// * Import (user 2026-11-30): an existing code updates name / unit (never status or links), only the
//   rows that are right are written, the preview shows from → to.
const { parseIdList } = require('./masterInput');

const CODE = /^[A-Za-z0-9._/-]{1,30}$/; // part numbers: "SKF.6205/2RS", "O_RING-12.5"
const NAME_MAX = 100;
const UNIT_MAX = 20;
const SPARE_PART_IMPORT_MAX = 2000;

// Export writes all five; import reads the first three (so an export is also the import template).
const SPARE_PART_COLUMNS = [
    { header: 'รหัส', key: 'code', width: 18 },
    { header: 'ชื่อ', key: 'name', width: 36 },
    { header: 'หน่วย', key: 'unit', width: 10 },
    { header: 'สถานะ', key: 'status', width: 12 },
    { header: 'ประเภท Component', key: 'componentTypes', width: 30 },
];

const text = (v) => (v == null ? '' : String(v).trim());

// code / name / unit only — shared by the form and the import
function validateFields(body) {
    const code = text(body?.code);
    const name = text(body?.name);
    const unit = text(body?.unit);
    if (!code) return { ok: false, message: 'กรุณากรอกรหัส' };
    if (!CODE.test(code)) return { ok: false, message: 'รหัสอะไหล่ใช้ได้เฉพาะ A-Z, 0-9 และ . _ - / ไม่เกิน 30 ตัว' };
    if (!name) return { ok: false, message: 'กรุณากรอกชื่อ' };
    if (name.length > NAME_MAX) return { ok: false, message: `ชื่อต้องไม่เกิน ${NAME_MAX} ตัวอักษร` };
    if (!unit) return { ok: false, message: 'กรุณากรอกหน่วย' };
    if (unit.length > UNIT_MAX) return { ok: false, message: `หน่วยต้องไม่เกิน ${UNIT_MAX} ตัวอักษร` };
    return { ok: true, value: { code, name, unit } };
}

function validateSparePartInput(body) {
    const base = validateFields(body);
    if (!base.ok) return base;
    const links = parseIdList(body.componentTypeIds);
    if (!links.ok) return { ok: false, message: 'ประเภท Component ไม่ถูกต้อง' };
    return { ok: true, value: { ...base.value, componentTypeIds: links.ids } };
}

// input = [{ row, code, name, unit }] (raw cells); existing = Map<lower code, { id, code, name, unit, status }>.
function parseSparePartRows(input, existing) {
    const seen = new Map(); // lower code → row (rows that will be written)
    return input.map((r) => {
        const out = { row: r.row, code: text(r.code), name: text(r.name), unit: text(r.unit), id: null, status: 'error', changes: null, message: '' };
        const v = validateFields(r);
        if (!v.ok) return { ...out, message: v.message };
        const lower = v.value.code.toLowerCase();
        if (seen.has(lower)) return { ...out, message: `รหัสซ้ำกับแถว ${seen.get(lower)}` };
        seen.set(lower, r.row);

        const cur = existing.get(lower);
        if (!cur) return { ...out, ...v.value, status: 'new' };
        const changes = {};
        for (const k of ['name', 'unit']) if (cur[k] !== v.value[k]) changes[k] = { from: cur[k], to: v.value[k] };
        const base = { ...out, ...v.value, code: cur.code, id: cur.id };
        if (!Object.keys(changes).length) return { ...base, status: 'same', message: 'ไม่มีการเปลี่ยนแปลง' };
        return { ...base, status: 'update', changes, message: cur.status === 'use' ? '' : 'ปิดใช้งานอยู่ — อัปเดตแต่ไม่เปิดใช้งาน' };
    });
}

function sparePartImportSummary(rows) {
    const out = { total: rows.length, new: 0, update: 0, same: 0, error: 0 };
    for (const r of rows) out[r.status]++;
    return out;
}

// Dropdown for a repair (B13b): every active part — those bound to the component's type first,
// then general ones, then the rest (not hidden: a part may fit a type nobody linked yet). By code.
function pickPartOptions(parts, componentTypeId) {
    const rank = (p) => (componentTypeId != null && p.componentTypeIds.includes(componentTypeId) ? 0 : p.componentTypeIds.length === 0 ? 1 : 2);
    const MATCH = ['type', 'general', 'other'];
    return parts
        .filter((p) => p.status === 'use')
        .map((p) => ({ ...p, rank: rank(p) }))
        .sort((a, b) => a.rank - b.rank || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
        .map(({ rank: r, ...p }) => ({ ...p, match: MATCH[r] }));
}

module.exports = { pickPartOptions, SPARE_PART_IMPORT_MAX, SPARE_PART_COLUMNS, validateSparePartInput, parseSparePartRows, sparePartImportSummary };
