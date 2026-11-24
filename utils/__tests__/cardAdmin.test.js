const { cardBindError, loginLogWhere, FAIL_REASONS } = require('../cardAdmin');

describe('cardBindError (B12b)', () => {
    const user = { id: 5, status: 'use' };

    it('valid number, active user, nobody holds it → null', () => {
        expect(cardBindError({ user, cardNo: '0123456789', holder: null })).toBeNull();
    });

    it('not 10 digits (normalizeCardNo gave null) → message', () => {
        expect(cardBindError({ user, cardNo: null, holder: null })).toMatch(/10 หลัก/);
    });

    it('inactive user → message', () => {
        expect(cardBindError({ user: { id: 5, status: 'inactive' }, cardNo: '0123456789', holder: null })).toMatch(/ปิดใช้งาน/);
    });

    it('active with someone else → names them', () => {
        expect(cardBindError({ user, cardNo: '0123456789', holder: { userId: 9, employeeCode: 'tech01', name: 'วีระ' } })).toBe('บัตรนี้ใช้งานอยู่กับ tech01 · วีระ — ยกเลิกบัตรของคนนั้นก่อน');
    });

    it('already active for this user → message', () => {
        expect(cardBindError({ user, cardNo: '0123456789', holder: { userId: 5, employeeCode: 'x', name: 'x' } })).toMatch(/ผูกกับผู้ใช้นี้อยู่แล้ว/);
    });
});

describe('loginLogWhere (filters)', () => {
    it('no filter → []', () => {
        expect(loginLogWhere({})).toEqual({ ok: true, value: [] });
    });

    it('Bangkok day range on createdAt', () => {
        const r = loginLogWhere({ from: '2026-11-24', to: '2026-11-24' });
        expect(r.value).toEqual([{ createdAt: { gte: new Date('2026-11-23T17:00:00Z'), lt: new Date('2026-11-24T17:00:00Z') } }]);
        expect(loginLogWhere({ from: '2026-11-25', to: '2026-11-24' }).ok).toBe(false);
    });

    it('method / success / failReason / userId — unknown values ignored', () => {
        expect(loginLogWhere({ method: 'card', success: '0', failReason: 'UNKNOWN_CARD', userId: '7' }).value).toEqual([{ method: 'card' }, { success: false }, { failReason: 'UNKNOWN_CARD' }, { userId: 7 }]);
        expect(loginLogWhere({ success: '1' }).value).toEqual([{ success: true }]);
        expect(loginLogWhere({ method: 'x', success: 'maybe', failReason: 'NOPE', userId: 'a' }).value).toEqual([]);
    });

    it('q searches what was typed / tapped and the user', () => {
        expect(loginLogWhere({ q: ' 0157 ' }).value).toEqual([{ OR: [{ identifier: { contains: '0157' } }, { user: { employeeCode: { contains: '0157' } } }, { user: { name: { contains: '0157' } } }] }]);
    });

    it('FAIL_REASONS = the codes AuthController writes', () => {
        expect(FAIL_REASONS).toEqual(['UNKNOWN_USER', 'WRONG_PASSWORD', 'UNKNOWN_CARD', 'REVOKED_CARD', 'INACTIVE_USER', 'INVALID_INPUT']);
    });
});
