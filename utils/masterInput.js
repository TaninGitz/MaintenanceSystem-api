// Shared input check for code + name masters (Department, Line — B3). Codes end up on QR
// labels, reports and filters, so keep them plain ASCII; names are free Thai text.
const CODE = /^[A-Za-z0-9_-]{1,20}$/;
const NAME_MAX = 100;

function validateCodeName(body) {
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!code) return { ok: false, message: 'กรุณากรอกรหัส' };
    if (!CODE.test(code)) return { ok: false, message: 'รหัสใช้ได้เฉพาะ A-Z, 0-9, - และ _ ไม่เกิน 20 ตัว' };
    if (!name) return { ok: false, message: 'กรุณากรอกชื่อ' };
    if (name.length > NAME_MAX) return { ok: false, message: `ชื่อต้องไม่เกิน ${NAME_MAX} ตัวอักษร` };
    return { ok: true, value: { code, name } };
}

// Machine (B4a) = code + name + optional model (B14a: modelId of a MachineModel; was free text).
function validateMachineInput(body) {
    const base = validateCodeName(body);
    if (!base.ok) return base;
    const raw = body.modelId;
    if (raw == null || raw === '') return { ok: true, value: { ...base.value, modelId: null } };
    const modelId = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw)) ? Number(raw) : NaN;
    if (!Number.isInteger(modelId) || modelId <= 0) return { ok: false, message: 'รุ่นไม่ถูกต้อง' };
    return { ok: true, value: { ...base.value, modelId } };
}

// Name-only masters (B4b): ComponentType (max 50), Component (max 100).
function validateName(body, max) {
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) return { ok: false, message: 'กรุณากรอกชื่อ' };
    if (name.length > max) return { ok: false, message: `ชื่อต้องไม่เกิน ${max} ตัวอักษร` };
    return { ok: true, value: { name } };
}

// Component type links of a code master (FailureCode B4c, SparePart B13a): missing = none (general);
// numbers or digit strings, positive, duplicates dropped.
function parseIdList(raw) {
    if (raw == null) return { ok: true, ids: [] };
    if (!Array.isArray(raw)) return { ok: false };
    const ids = [];
    for (const x of raw) {
        const n = typeof x === 'string' && /^\d+$/.test(x) ? Number(x) : x;
        if (!Number.isInteger(n) || n <= 0) return { ok: false };
        if (!ids.includes(n)) ids.push(n);
    }
    return { ok: true, ids };
}

module.exports = { validateCodeName, validateMachineInput, validateName, parseIdList };
