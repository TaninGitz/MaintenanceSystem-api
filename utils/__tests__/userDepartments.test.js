const { deptIdsOf, actorDeptIds, inMyDepts, deptFilter, parseExtraDepartmentIds } = require('../userDepartments');

// B25 (user 2026-12-03): a user may look after departments besides their home one.
describe('deptIdsOf — home + extra, as put in the access token', () => {
    it('home first, then the extra ones', () => {
        expect(deptIdsOf(1, [3, 2])).toEqual([1, 3, 2]);
    });
    it('home listed again as an extra counts once', () => {
        expect(deptIdsOf(1, [1, 2, 2])).toEqual([1, 2]);
    });
    it('no home (admin) — just the extra ones', () => {
        expect(deptIdsOf(null, [4])).toEqual([4]);
    });
    it('nothing at all → []', () => {
        expect(deptIdsOf(null)).toEqual([]);
    });
    it('ignores junk ids', () => {
        expect(deptIdsOf(1, [0, -2, 'x', null, 2.5, 3])).toEqual([1, 3]);
    });
});

describe('actorDeptIds — the actor built from req.user', () => {
    it('uses departmentIds from the token', () => {
        expect(actorDeptIds({ departmentId: 1, departmentIds: [1, 2] })).toEqual([1, 2]);
    });
    it('a token from before B25 (no departmentIds) → just the home one', () => {
        expect(actorDeptIds({ departmentId: 5 })).toEqual([5]);
    });
    it('no department at all → []', () => {
        expect(actorDeptIds({ departmentId: null })).toEqual([]);
        expect(actorDeptIds({})).toEqual([]);
    });
});

describe('inMyDepts', () => {
    const lead = { departmentId: 1, departmentIds: [1, 2, 3] };
    it('home and extra departments match', () => {
        expect(inMyDepts(lead, 1)).toBe(true);
        expect(inMyDepts(lead, 3)).toBe(true);
    });
    it('another department does not', () => {
        expect(inMyDepts(lead, 9)).toBe(false);
    });
    it('a row with no department never matches (not even an actor without one)', () => {
        expect(inMyDepts(lead, null)).toBe(false);
        expect(inMyDepts({ departmentId: null }, null)).toBe(false);
    });
});

describe('deptFilter — Prisma value for a departmentId column', () => {
    it('one id → the id itself', () => {
        expect(deptFilter([4])).toBe(4);
    });
    it('several → { in: [...] }', () => {
        expect(deptFilter([4, 7])).toEqual({ in: [4, 7] });
    });
});

describe('parseExtraDepartmentIds — body.extraDepartmentIds of user create / update', () => {
    it('not sent → null (leave as is)', () => {
        expect(parseExtraDepartmentIds(undefined, 1)).toEqual({ ok: true, value: null });
    });
    it('an array of ids (strings from forms too), unique, without the home department', () => {
        expect(parseExtraDepartmentIds(['3', 2, 3, 1], 1)).toEqual({ ok: true, value: [3, 2] });
    });
    it('empty array clears them', () => {
        expect(parseExtraDepartmentIds([], 1)).toEqual({ ok: true, value: [] });
    });
    it('not an array or a bad id → error', () => {
        expect(parseExtraDepartmentIds('2', 1).ok).toBe(false);
        expect(parseExtraDepartmentIds([2, 'x'], 1).ok).toBe(false);
        expect(parseExtraDepartmentIds([0], 1).ok).toBe(false);
    });
    it('caps the list (a user can not look after the whole factory by mistake of a bad client)', () => {
        expect(parseExtraDepartmentIds(Array.from({ length: 51 }, (_, i) => i + 2), 1).ok).toBe(false);
    });
});
