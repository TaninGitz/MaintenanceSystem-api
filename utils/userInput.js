// User management rules (B12a, spec §4.2–§4.3). Pure.
const crypto = require('crypto');
const { ROLES } = require('./rbacMatrix');

const CODE = /^[A-Za-z0-9._-]{1,30}$/;
const NAME_MAX = 100;
const posInt = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);

// body → { employeeCode (create only), name, departmentId|null, roles[] }. The employee code is the
// login id and is never reused (users are never deleted), so it can't be edited afterwards.
// A department is required for everyone except a system ADMIN with no other role (B2a).
function validateUserInput(body, { create }) {
    const value = {};
    if (create) {
        const code = typeof body?.employeeCode === 'string' ? body.employeeCode.trim() : '';
        if (!code) return { ok: false, message: 'กรุณากรอกรหัสพนักงาน' };
        if (!CODE.test(code)) return { ok: false, message: 'รหัสพนักงานใช้ได้เฉพาะ A-Z, 0-9, . _ - ไม่เกิน 30 ตัว' };
        value.employeeCode = code;
    }
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) return { ok: false, message: 'กรุณากรอกชื่อ' };
    if (name.length > NAME_MAX) return { ok: false, message: `ชื่อต้องไม่เกิน ${NAME_MAX} ตัวอักษร` };

    if (!Array.isArray(body?.roles) || !body.roles.length) return { ok: false, message: 'กรุณาเลือก Role อย่างน้อย 1 อย่าง' };
    const roles = [...new Set(body.roles)];
    if (!roles.every((r) => ROLES.includes(r))) return { ok: false, message: 'Role ไม่ถูกต้อง' };

    const raw = body.departmentId;
    const departmentId = raw == null || raw === '' ? null : posInt(raw);
    if (raw != null && raw !== '' && !departmentId) return { ok: false, message: 'แผนกไม่ถูกต้อง' };
    const adminOnly = roles.length === 1 && roles[0] === 'ADMIN';
    if (!departmentId && !adminOnly) return { ok: false, message: 'กรุณาเลือกแผนก (ไม่สังกัดแผนกได้เฉพาะ ADMIN อย่างเดียว)' };

    return { ok: true, value: { ...value, name, departmentId, roles } };
}

// Changes that would lock everyone out. target = { id, status, roles } as stored; next = the
// requested { status } or { roles }; activeAdmins = active users holding ADMIN (counted after
// locking — see UserController). Returns an error message or null.
function guardUserChange({ actorId, target, next, activeAdmins }) {
    const self = actorId === target.id;
    const isActiveAdmin = target.status === 'use' && target.roles.includes('ADMIN');
    const deactivating = next.status === 'inactive';
    const losingAdmin = next.roles && target.roles.includes('ADMIN') && !next.roles.includes('ADMIN');
    if (self && deactivating) return 'ห้ามปิดใช้งานบัญชีตัวเอง';
    if (self && losingAdmin) return 'ห้ามถอด Role ADMIN ของตัวเอง';
    if (isActiveAdmin && (deactivating || losingAdmin) && activeAdmins <= 1) return 'ต้องมี ADMIN ที่ใช้งานอยู่อย่างน้อย 1 คน — นี่คือ ADMIN คนสุดท้าย';
    return null;
}

// Temporary password shown once to the admin (create / reset / import); the user must change it at login.
// B22 (user 2026-12-03): "abc-1234" so an employee can remember it and read it out — 23³ × 10⁴ ≈ 120M,
// fine for a one-time password behind loginLimiter + forced change. Letters skip the look-alikes i l o.
const TEMP_LETTERS = 'abcdefghjkmnpqrstuvwxyz';
const pick = (chars, n, randomInt) => Array.from({ length: n }, () => chars[randomInt(chars.length)]).join('');
function tempPassword(randomInt = crypto.randomInt) {
    return `${pick(TEMP_LETTERS, 3, randomInt)}-${pick('0123456789', 4, randomInt)}`;
}

const sameRoles = (a, b) => a.length === b.length && a.every((r) => b.includes(r));

module.exports = { validateUserInput, guardUserChange, tempPassword, sameRoles, TEMP_LETTERS };
