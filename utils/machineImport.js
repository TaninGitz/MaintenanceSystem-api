// Machine Export / Import (B39). Pure. Decisions (user 2026-12-08):
// * an existing code (any case) updates name, line (moving is allowed) and the model LABEL — the file
//   is the truth (blank model = none) and the machine's component tree is never touched
// * a new machine gets a copy of its model's template, as the form does (B14b) — the preview says how
//   many nodes · an unknown model name becomes a new model (no template yet) · a line must exist and
//   be active (a line belongs to a department, so it is never created here)
// * an inactive model is allowed only when the machine already has it (MachineController.modelAllowed)
// * status is not read (deactivating needs a reason, B32) · only the rows that are right are written
const { validateCodeName } = require('./masterInput');

const MACHINE_IMPORT_MAX = 2000;
const MODEL_NAME_MAX = 100; // MachineModel.name NVarChar(100)

// Export writes all five; import reads the first four (so an export is also the import template).
const MACHINE_COLUMNS = [
    { header: 'รหัสเครื่อง', key: 'code', width: 16 },
    { header: 'ชื่อ', key: 'name', width: 32 },
    { header: 'รหัสไลน์', key: 'line', width: 12 },
    { header: 'รุ่น', key: 'model', width: 24 },
    { header: 'สถานะ', key: 'status', width: 12 },
];

const text = (v) => (v == null ? '' : String(v).trim().replace(/\s+/g, ' '));
// Map key for a model name: case and repeated spaces ignored. The controller builds its map with it.
const nameKey = (name) => text(name).toLowerCase();

function templateMessage(model, isNewModel) {
    if (isNewModel) return 'รุ่นใหม่ — ยังไม่มีแม่แบบ จึงยังไม่มีโครงสร้าง Component';
    if (!model) return '';
    if (!model.templateCount) return 'รุ่นนี้ยังไม่มีแม่แบบ — ยังไม่มีโครงสร้าง Component';
    return `ได้โครงสร้าง Component ${model.templateCount} จุดจากแม่แบบของรุ่น`;
}

// input = [{ row, code, name, line, model }] (raw cells)
// existing = Map<lower code, { id, code, name, lineCode, modelId, modelName, status, updatedAt }>
// lines = Map<lower code, { id, code, status }> · models = Map<nameKey, { id, name, status, templateCount }>
function parseMachineRows(input, { existing, lines, models }) {
    const seen = new Map(); // lower code → row
    const newModels = new Map(); // nameKey → first spelling in the file
    return input.map((r) => {
        const out = { row: r.row, code: text(r.code), name: text(r.name), lineCode: text(r.line), modelName: text(r.model), lineId: null, modelId: null, newModel: null, templateCount: null, id: null, updatedAt: null, status: 'error', changes: null, message: '' };
        const error = (message) => ({ ...out, message });

        const v = validateCodeName({ code: text(r.code), name: text(r.name) });
        if (!v.ok) return error(v.message);
        const lower = v.value.code.toLowerCase();
        if (seen.has(lower)) return error(`รหัสซ้ำกับแถว ${seen.get(lower)}`);
        const cur = existing.get(lower);

        if (!out.lineCode) return error('กรุณากรอกรหัสไลน์');
        const line = lines.get(out.lineCode.toLowerCase());
        if (!line) return error(`ไม่พบไลน์ "${out.lineCode}"`);
        if (line.status !== 'use') return error(`ไลน์ "${line.code}" ถูกลบไปแล้ว`);

        let model = null;
        let newModel = null;
        if (out.modelName) {
            model = models.get(nameKey(out.modelName)) ?? null;
            if (model && model.status !== 'use' && model.id !== cur?.modelId) return error(`รุ่น "${model.name}" ปิดใช้งานอยู่`);
            if (!model) {
                if (out.modelName.length > MODEL_NAME_MAX) return error(`ชื่อรุ่นต้องไม่เกิน ${MODEL_NAME_MAX} ตัวอักษร`);
                newModel = newModels.get(nameKey(out.modelName)) ?? out.modelName;
            }
        }
        seen.set(lower, r.row);
        if (newModel && !newModels.has(nameKey(newModel))) newModels.set(nameKey(newModel), newModel);

        const base = { ...out, code: v.value.code, name: v.value.name, lineCode: line.code, lineId: line.id, modelName: model?.name ?? newModel ?? '', modelId: model?.id ?? null, newModel };
        if (!cur) return { ...base, status: 'new', templateCount: model?.templateCount ?? 0, message: templateMessage(model, !!newModel) };

        const changes = {};
        if (cur.name !== base.name) changes.name = { from: cur.name, to: base.name };
        if (cur.lineCode !== base.lineCode) changes.line = { from: cur.lineCode, to: base.lineCode };
        if (nameKey(cur.modelName ?? '') !== nameKey(base.modelName)) changes.model = { from: cur.modelName ?? '', to: base.modelName };
        const upd = { ...base, code: cur.code, id: cur.id, updatedAt: cur.updatedAt };
        if (!Object.keys(changes).length) return { ...upd, status: 'same', message: 'ไม่มีการเปลี่ยนแปลง' };
        const notes = [];
        if (changes.model) notes.push('เปลี่ยนแค่ป้ายรุ่น — โครงสร้าง Component เดิมคงไว้');
        if (cur.status !== 'use') notes.push('ปิดใช้งานอยู่ — อัปเดตแต่ไม่เปิดใช้งาน');
        return { ...upd, status: 'update', changes, message: notes.join(' · ') };
    });
}

function machineImportSummary(rows) {
    const out = { total: rows.length, new: 0, update: 0, same: 0, error: 0, newModels: [] };
    const keys = new Set();
    for (const r of rows) {
        out[r.status]++;
        if ((r.status !== 'new' && r.status !== 'update') || !r.newModel || keys.has(nameKey(r.newModel))) continue;
        keys.add(nameKey(r.newModel));
        out.newModels.push(r.newModel);
    }
    return out;
}

module.exports = { MACHINE_IMPORT_MAX, MACHINE_COLUMNS, nameKey, parseMachineRows, machineImportSummary };
