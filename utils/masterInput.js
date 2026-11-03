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

module.exports = { validateCodeName };
