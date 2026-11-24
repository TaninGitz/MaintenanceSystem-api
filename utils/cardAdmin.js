// Cards + login history admin (B12b, spec §4.2). Pure.
const { bangkokDayRange } = require('./dateRange');

// Why a card can't be bound (null = OK). cardNo = normalizeCardNo(input) (null when not 10 digits);
// holder = { userId, employeeCode, name } of the user it is ACTIVE with, or null. A number is active
// for one person at a time (user 2026-11-24: refuse and name the holder — no silent transfer).
function cardBindError({ user, cardNo, holder }) {
    if (!cardNo) return 'เลขบัตรต้องเป็นตัวเลข 10 หลักตามที่เครื่องอ่านส่ง';
    if (user.status !== 'use') return 'ผู้ใช้นี้ถูกปิดใช้งาน — เปิดใช้งานก่อนผูกบัตร';
    if (holder && holder.userId === user.id) return 'บัตรนี้ผูกกับผู้ใช้นี้อยู่แล้ว';
    if (holder) return `บัตรนี้ใช้งานอยู่กับ ${holder.employeeCode} · ${holder.name} — ยกเลิกบัตรของคนนั้นก่อน`;
    return null;
}

const FAIL_REASONS = ['UNKNOWN_USER', 'WRONG_PASSWORD', 'UNKNOWN_CARD', 'REVOKED_CARD', 'INACTIVE_USER', 'INVALID_INPUT'];
const posInt = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);

// ?from&to (Bangkok days on createdAt) &method &success=1|0 &failReason &userId &q → Prisma AND list
function loginLogWhere(query) {
    const and = [];
    const range = bangkokDayRange(query.from, query.to);
    if (!range.ok) return range;
    if (range.value) and.push({ createdAt: range.value });
    if (['password', 'card'].includes(query.method)) and.push({ method: query.method });
    if (query.success === '1' || query.success === '0') and.push({ success: query.success === '1' });
    if (FAIL_REASONS.includes(query.failReason)) and.push({ failReason: query.failReason });
    const userId = posInt(query.userId);
    if (userId) and.push({ userId });
    const q = String(query.q ?? '').trim();
    if (q) and.push({ OR: [{ identifier: { contains: q } }, { user: { employeeCode: { contains: q } } }, { user: { name: { contains: q } } }] });
    return { ok: true, value: and };
}

module.exports = { cardBindError, loginLogWhere, FAIL_REASONS };
