const { validateUserInput, guardUserChange, tempPassword, sameRoles, TEMP_LETTERS } = require('../userInput');

describe('validateUserInput (B12a)', () => {
    const base = { employeeCode: ' E1001 ', name: '  สมชาย ใจดี ', departmentId: '3', roles: ['REQUESTER'] };

    it('create: trims, parses department, keeps roles', () => {
        expect(validateUserInput(base, { create: true })).toEqual({ ok: true, value: { employeeCode: 'E1001', name: 'สมชาย ใจดี', departmentId: 3, roles: ['REQUESTER'] } });
    });

    it('update: employeeCode is ignored (login id, never changes)', () => {
        expect(validateUserInput({ ...base, employeeCode: 'X' }, { create: false }).value).toEqual({ name: 'สมชาย ใจดี', departmentId: 3, roles: ['REQUESTER'] });
    });

    it('employeeCode: required, A-Z 0-9 . _ -, ≤ 30', () => {
        expect(validateUserInput({ ...base, employeeCode: '' }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, employeeCode: 'ab cd' }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, employeeCode: 'สมชาย' }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, employeeCode: 'a'.repeat(31) }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, employeeCode: 'tech.01_A-2' }, { create: true }).ok).toBe(true);
    });

    it('name: required, ≤ 100', () => {
        expect(validateUserInput({ ...base, name: '  ' }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, name: 'ก'.repeat(101) }, { create: true }).ok).toBe(false);
    });

    it('roles: at least one, known names only (exact case), de-duplicated', () => {
        expect(validateUserInput({ ...base, roles: [] }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, roles: 'ADMIN' }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, roles: ['admin'] }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, roles: ['BOSS'] }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, roles: ['LEADER', 'TECHNICIAN', 'LEADER'] }, { create: true }).value.roles).toEqual(['LEADER', 'TECHNICIAN']);
    });

    it('department: required unless the only role is ADMIN', () => {
        expect(validateUserInput({ ...base, departmentId: '' }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, departmentId: 'x' }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, departmentId: null, roles: ['ADMIN'] }, { create: true })).toMatchObject({ ok: true, value: { departmentId: null } });
        expect(validateUserInput({ ...base, departmentId: null, roles: ['ADMIN', 'LEADER'] }, { create: true }).ok).toBe(false);
        expect(validateUserInput({ ...base, departmentId: '2', roles: ['ADMIN'] }, { create: true }).value.departmentId).toBe(2);
    });
});

describe('guardUserChange (self / last active ADMIN)', () => {
    const admin = (id) => ({ id, status: 'use', roles: ['ADMIN'] });
    const tech = { id: 9, status: 'use', roles: ['TECHNICIAN'] };

    it('cannot deactivate yourself', () => {
        expect(guardUserChange({ actorId: 1, target: admin(1), next: { status: 'inactive' }, activeAdmins: 3 })).toMatch(/ตัวเอง/);
    });

    it('cannot remove ADMIN from yourself', () => {
        expect(guardUserChange({ actorId: 1, target: admin(1), next: { roles: ['LEADER'] }, activeAdmins: 3 })).toMatch(/ตัวเอง/);
        expect(guardUserChange({ actorId: 1, target: admin(1), next: { roles: ['ADMIN', 'LEADER'] }, activeAdmins: 3 })).toBeNull();
    });

    it('the last active ADMIN can be neither deactivated nor lose ADMIN', () => {
        expect(guardUserChange({ actorId: 2, target: admin(1), next: { status: 'inactive' }, activeAdmins: 1 })).toMatch(/คนสุดท้าย/);
        expect(guardUserChange({ actorId: 2, target: admin(1), next: { roles: ['LEADER'] }, activeAdmins: 1 })).toMatch(/คนสุดท้าย/);
        expect(guardUserChange({ actorId: 2, target: admin(1), next: { status: 'inactive' }, activeAdmins: 2 })).toBeNull();
    });

    it('an inactive admin does not count; other users are free', () => {
        expect(guardUserChange({ actorId: 2, target: { id: 1, status: 'inactive', roles: ['ADMIN'] }, next: { roles: ['LEADER'] }, activeAdmins: 1 })).toBeNull();
        expect(guardUserChange({ actorId: 1, target: tech, next: { status: 'inactive' }, activeAdmins: 1 })).toBeNull();
        expect(guardUserChange({ actorId: 1, target: tech, next: { status: 'use' }, activeAdmins: 1 })).toBeNull();
    });
});

// B22 (user 2026-12-03): easy to remember and read out — "abc-1234"
describe('tempPassword', () => {
    it('3 lowercase letters, a dash, 4 digits', () => {
        for (let i = 0; i < 200; i++) expect(tempPassword()).toMatch(/^[a-z]{3}-[0-9]{4}$/);
    });

    it('letters leave out the look-alikes i l o', () => {
        expect(TEMP_LETTERS).toHaveLength(23);
        expect(TEMP_LETTERS).not.toMatch(/[ilo]/);
        for (let i = 0; i < 200; i++) expect(tempPassword()).not.toMatch(/[ilo]/);
    });

    it('long enough for the change-password rule (>= 6)', () => {
        expect(tempPassword().length).toBeGreaterThanOrEqual(6);
    });

    it('uses the injected random source — lowest / highest pick', () => {
        expect(tempPassword(() => 0)).toBe('aaa-0000');
        expect(tempPassword((n) => n - 1)).toBe('zzz-9999');
    });

    it('asks for one letter index per letter and one digit per digit', () => {
        const asked = [];
        tempPassword((n) => (asked.push(n), 0));
        expect(asked).toEqual([23, 23, 23, 10, 10, 10, 10]);
    });
});

describe('sameRoles', () => {
    it('order-insensitive set equality', () => {
        expect(sameRoles(['A', 'B'], ['B', 'A'])).toBe(true);
        expect(sameRoles(['A'], ['A', 'B'])).toBe(false);
    });
});
