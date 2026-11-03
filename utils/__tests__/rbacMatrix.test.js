const { ROLES, PERMISSIONS, ROLE_PERMISSIONS, permissionsOf } = require('../rbacMatrix');

// Who holds a permission, as a sorted list of role codes — reads like a column of spec §3.1.
const holders = (code) => ROLES.filter((r) => ROLE_PERMISSIONS[r].includes(code)).sort();

describe('rbacMatrix — structure', () => {
    test('defines exactly the 6 roles of spec §3', () => {
        expect(ROLES).toEqual(['REQUESTER', 'REQUESTER_LEAD', 'TECHNICIAN', 'LEADER', 'SUPERVISOR', 'ADMIN']);
        expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...ROLES].sort());
    });

    test('every granted code is a declared permission (no typos)', () => {
        const declared = new Set(PERMISSIONS.map((p) => p.code));
        for (const r of ROLES) for (const c of ROLE_PERMISSIONS[r]) expect(declared).toContain(c);
    });

    test('every declared permission is granted to at least one role', () => {
        for (const p of PERMISSIONS) expect(holders(p.code).length).toBeGreaterThan(0);
    });

    test('no duplicate permission codes, none duplicated within a role', () => {
        const codes = PERMISSIONS.map((p) => p.code);
        expect(new Set(codes).size).toBe(codes.length);
        for (const r of ROLES) expect(new Set(ROLE_PERMISSIONS[r]).size).toBe(ROLE_PERMISSIONS[r].length);
    });
});

describe('rbacMatrix — spec §3.1 rows', () => {
    test('แจ้งซ่อม: everyone except ADMIN', () => {
        expect(holders('repair.create')).toEqual(['LEADER', 'REQUESTER', 'REQUESTER_LEAD', 'SUPERVISOR', 'TECHNICIAN']);
    });

    test('ดูใบของแผนก vs ดูงานทั้งหมด', () => {
        expect(holders('repair.view.dept')).toEqual(['REQUESTER', 'REQUESTER_LEAD']);
        expect(holders('repair.view.all')).toEqual(['ADMIN', 'LEADER', 'SUPERVISOR', 'TECHNICIAN']);
    });

    test('ยกเลิกใบ: own / dept / any', () => {
        expect(holders('repair.cancel.own')).toEqual(['REQUESTER']);
        expect(holders('repair.cancel.dept')).toEqual(['REQUESTER_LEAD']);
        expect(holders('repair.cancel.any')).toEqual(['LEADER', 'SUPERVISOR']);
    });

    test('ยืนยันรับเครื่อง / ตีกลับ: REQUESTER_LEAD only', () => {
        expect(holders('repair.confirm')).toEqual(['REQUESTER_LEAD']);
    });

    test('ซ่อม (รับงาน/บันทึก/ซ่อมเสร็จ): TECHNICIAN, LEADER, SUPERVISOR — not ADMIN', () => {
        expect(holders('repair.work')).toEqual(['LEADER', 'SUPERVISOR', 'TECHNICIAN']);
    });

    test('มอบหมาย/โอน, Priority, แก้หลังซ่อมเสร็จ: LEADER + SUPERVISOR', () => {
        for (const c of ['repair.assign', 'repair.priority', 'repair.edit_done']) {
            expect(holders(c)).toEqual(['LEADER', 'SUPERVISOR']);
        }
    });

    test('รายงาน: dept for requesters, all for LEADER/SUPERVISOR/ADMIN, none for TECHNICIAN', () => {
        expect(holders('report.view.dept')).toEqual(['REQUESTER', 'REQUESTER_LEAD']);
        expect(holders('report.view.all')).toEqual(['ADMIN', 'LEADER', 'SUPERVISOR']);
    });

    test('Master + calendar', () => {
        expect(holders('master.manage')).toEqual(['ADMIN', 'SUPERVISOR']);
        expect(holders('calendar.company')).toEqual(['ADMIN']);
        expect(holders('calendar.line')).toEqual(['ADMIN', 'SUPERVISOR']);
    });

    test('admin-only: user / role / setting', () => {
        for (const c of ['user.manage', 'role.manage', 'setting.manage']) expect(holders(c)).toEqual(['ADMIN']);
    });

    test('audit.view: SUPERVISOR + ADMIN (approved 2026-11-02, not in spec)', () => {
        expect(holders('audit.view')).toEqual(['ADMIN', 'SUPERVISOR']);
    });

    test('template Example is gone (B3) — no example.manage', () => {
        expect(PERMISSIONS.map((p) => p.code)).not.toContain('example.manage');
    });
});

describe('permissionsOf', () => {
    test('returns the role list, unknown role → []', () => {
        expect(permissionsOf('REQUESTER_LEAD')).toContain('repair.confirm');
        expect(permissionsOf('NOPE')).toEqual([]);
        expect(permissionsOf(undefined)).toEqual([]);
    });
});
