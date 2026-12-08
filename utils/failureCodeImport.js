// Failure code Export / Import (B38). Pure. Decisions (user 2026-12-08):
// * an existing code updates name + component type links; the file is the truth for links
//   (blank / "ทั่วไป" = general) · the status column is not read (open / close in the UI)
// * group is fixed after create (utils/failureCode) → an existing code under another group = error
// * an unknown type name becomes a new component type; the name of a deleted type = error (no
//   second type with that name) · links to deleted types are kept by the API (componentTypeLinks),
//   so "(ลบแล้ว)" names from an export are skipped here
// * only the rows that are right are written (same as spare parts B13a)
const { GROUPS, GROUP_TH } = require('./failureCode');
const { validateCodeName } = require('./masterInput');

const FC_IMPORT_MAX = 2000;
const TYPE_NAME_MAX = 50; // ComponentType.name NVarChar(50)
const GENERAL = 'ทั่วไป';

// Export writes all five; import reads the first four (so an export is also the import template).
const FC_COLUMNS = [
    { header: 'กลุ่ม', key: 'group', width: 12 },
    { header: 'รหัส', key: 'code', width: 14 },
    { header: 'ชื่อ', key: 'name', width: 36 },
    { header: 'ประเภท Component', key: 'types', width: 40 },
    { header: 'สถานะ', key: 'status', width: 12 },
];

const text = (v) => (v == null ? '' : String(v).trim().replace(/\s+/g, ' '));
// Map key for a component type name: case and repeated spaces ignored (SQL Server compares names
// case-insensitively too). The controller builds its type map with the same key.
const typeKey = (name) => text(name).toLowerCase();
const byName = (a, b) => a.localeCompare(b, 'th');
const typesText = (names) => (names.length ? [...names].sort(byName).join(', ') : GENERAL);

function parseGroup(raw) {
    const s = text(raw);
    const byCode = GROUPS.find((g) => g === s.toUpperCase());
    if (byCode) return byCode;
    return GROUPS.find((g) => GROUP_TH[g] === s) ?? null;
}

// "Pump, Seal" → ['Pump', 'Seal'] · blank / "ทั่วไป" → [] · "X (ลบแล้ว)" skipped · duplicates dropped
function parseTypeNames(raw) {
    const out = [];
    for (const part of text(raw).split(/[,，]/)) {
        const name = text(part);
        if (!name || name === GENERAL || name.endsWith('(ลบแล้ว)')) continue;
        if (!out.some((n) => typeKey(n) === typeKey(name))) out.push(name);
    }
    return out;
}

// input = [{ row, group, code, name, types }] (raw cells)
// existing = Map<lower code, { id, group, code, name, status, updatedAt, typeNames (active types) }>
// types = Map<typeKey(name), { id, name, status }> — an active type wins over a deleted one of the same name
function parseFailureCodeRows(input, { existing, types }) {
    const seen = new Map(); // lower code → row
    const newTypes = new Map(); // typeKey → first spelling in the file
    return input.map((r) => {
        const out = { row: r.row, group: text(r.group), code: text(r.code), name: text(r.name), typeNames: [], newTypes: [], id: null, updatedAt: null, status: 'error', changes: null, message: '' };
        const error = (message) => ({ ...out, message });

        const group = parseGroup(r.group);
        if (!group) return error('กลุ่มต้องเป็น อาการ / สาเหตุ / การแก้ไข');
        const v = validateCodeName({ code: text(r.code), name: text(r.name) });
        if (!v.ok) return error(v.message);
        const lower = v.value.code.toLowerCase();
        if (seen.has(lower)) return error(`รหัสซ้ำกับแถว ${seen.get(lower)}`);

        const typeNames = [];
        const rowNew = [];
        for (const name of parseTypeNames(r.types)) {
            const t = types.get(typeKey(name));
            if (t && t.status !== 'use') return error(`ประเภท "${t.name}" ถูกลบไปแล้ว — แก้ชื่อในไฟล์ หรือใช้ประเภทอื่น`);
            if (t) {
                typeNames.push(t.name);
                continue;
            }
            if (name.length > TYPE_NAME_MAX) return error(`ชื่อประเภท Component ต้องไม่เกิน ${TYPE_NAME_MAX} ตัวอักษร`);
            const spelled = newTypes.get(typeKey(name)) ?? name;
            typeNames.push(spelled);
            rowNew.push(spelled);
        }

        const cur = existing.get(lower);
        if (cur && cur.group !== group) return error(`กลุ่มแก้ไม่ได้ — รหัสนี้เป็น${GROUP_TH[cur.group]}`);
        seen.set(lower, r.row);
        for (const n of rowNew) if (!newTypes.has(typeKey(n))) newTypes.set(typeKey(n), n);

        const base = { ...out, group, code: v.value.code, name: v.value.name, typeNames, newTypes: rowNew };
        if (!cur) return { ...base, status: 'new' };

        const changes = {};
        if (cur.name !== v.value.name) changes.name = { from: cur.name, to: v.value.name };
        const before = typesText(cur.typeNames);
        const after = typesText(typeNames);
        if (typeKey(before) !== typeKey(after)) changes.types = { from: before, to: after };
        const row = { ...base, code: cur.code, id: cur.id, updatedAt: cur.updatedAt };
        if (!Object.keys(changes).length) return { ...row, status: 'same', message: 'ไม่มีการเปลี่ยนแปลง' };
        return { ...row, status: 'update', changes, message: cur.status === 'use' ? '' : 'ปิดใช้งานอยู่ — อัปเดตแต่ไม่เปิดใช้งาน' };
    });
}

function failureCodeImportSummary(rows) {
    const out = { total: rows.length, new: 0, update: 0, same: 0, error: 0, newTypes: [] };
    const keys = new Set();
    for (const r of rows) {
        out[r.status]++;
        if (r.status !== 'new' && r.status !== 'update') continue;
        for (const n of r.newTypes) {
            if (keys.has(typeKey(n))) continue;
            keys.add(typeKey(n));
            out.newTypes.push(n);
        }
    }
    return out;
}

module.exports = { FC_IMPORT_MAX, FC_COLUMNS, GENERAL, typeKey, typesText, parseGroup, parseTypeNames, parseFailureCodeRows, failureCodeImportSummary };
