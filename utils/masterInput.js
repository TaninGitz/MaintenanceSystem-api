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

// Machine (B4a) = code + name + optional free-text model (MachineModel table is Phase 2).
function validateMachineInput(body) {
    const base = validateCodeName(body);
    if (!base.ok) return base;
    const raw = body.model ?? '';
    if (typeof raw !== 'string') return { ok: false, message: 'รุ่นต้องเป็นข้อความ' };
    const model = raw.trim();
    if (model.length > NAME_MAX) return { ok: false, message: `รุ่นต้องไม่เกิน ${NAME_MAX} ตัวอักษร` };
    return { ok: true, value: { ...base.value, model: model || null } };
}

// Name-only masters (B4b): ComponentType (max 50), Component (max 100).
function validateName(body, max) {
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) return { ok: false, message: 'กรุณากรอกชื่อ' };
    if (name.length > max) return { ok: false, message: `ชื่อต้องไม่เกิน ${max} ตัวอักษร` };
    return { ok: true, value: { name } };
}

module.exports = { validateCodeName, validateMachineInput, validateName };
