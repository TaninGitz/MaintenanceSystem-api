const { parseRoles, cardFromCell, parseImportRows, importSummary, IMPORT_MAX, TEMPLATE_COLUMNS, templateSheets } = require('../userImport');

describe('parseRoles (B12c)', () => {
    it('accepts codes, any case, comma separated (also Thai comma / spaces)', () => {
        expect(parseRoles('TECHNICIAN')).toEqual({ ok: true, roles: ['TECHNICIAN'] });
        expect(parseRoles(' technician , Leader ')).toEqual({ ok: true, roles: ['TECHNICIAN', 'LEADER'] });
        expect(parseRoles('REQUESTER，REQUESTER_LEAD')).toEqual({ ok: true, roles: ['REQUESTER', 'REQUESTER_LEAD'] });
    });

    it('accepts the Thai labels the UI shows', () => {
        expect(parseRoles('ผู้แจ้งซ่อม, หัวหน้าไลน์')).toEqual({ ok: true, roles: ['REQUESTER', 'REQUESTER_LEAD'] });
        expect(parseRoles('ช่างซ่อมบำรุง,หัวหน้าช่าง,Supervisor,Admin')).toEqual({ ok: true, roles: ['TECHNICIAN', 'LEADER', 'SUPERVISOR', 'ADMIN'] });
        expect(parseRoles('Supervisor ซ่อมบำรุง')).toEqual({ ok: true, roles: ['SUPERVISOR'] });
    });

    it('drops duplicates and empty parts', () => {
        expect(parseRoles('TECHNICIAN,,ช่างซ่อมบำรุง,')).toEqual({ ok: true, roles: ['TECHNICIAN'] });
    });

    it('rejects blank and unknown roles, naming the unknown ones', () => {
        expect(parseRoles('')).toEqual({ ok: false, message: 'กรุณาระบุ Role' });
        expect(parseRoles(null)).toEqual({ ok: false, message: 'กรุณาระบุ Role' });
        expect(parseRoles('TECHNICIAN, Boss, X')).toEqual({ ok: false, message: 'ไม่รู้จัก Role: Boss, X' });
    });
});

describe('cardFromCell (B12c — 10 digits as the reader sends)', () => {
    it('blank → no card', () => {
        for (const v of [null, undefined, '', '   ']) expect(cardFromCell(v)).toEqual({ cardNo: null });
    });

    it('a 10-digit text cell as is (trimmed)', () => {
        expect(cardFromCell(' 0157616269 ')).toEqual({ cardNo: '0157616269', padded: false });
    });

    it('a number cell that lost its leading zeros → padded to 10 (user 2026-11-30)', () => {
        expect(cardFromCell(157616269)).toEqual({ cardNo: '0157616269', padded: true });
        expect(cardFromCell(2)).toEqual({ cardNo: '0000000002', padded: true });
        expect(cardFromCell(1192853835)).toEqual({ cardNo: '1192853835', padded: false });
    });

    it('rejects text that is not exactly 10 digits — only number cells are padded', () => {
        const msg = 'เลขบัตรต้องเป็นตัวเลข 10 หลัก';
        expect(cardFromCell('157616269')).toEqual({ error: msg });
        expect(cardFromCell('101,02189')).toEqual({ error: msg });
        expect(cardFromCell('01576162691')).toEqual({ error: msg });
    });

    it('rejects numbers that cannot be a card (too long, fraction, negative)', () => {
        const msg = 'เลขบัตรต้องเป็นตัวเลข 10 หลัก';
        expect(cardFromCell(12345678901)).toEqual({ error: msg });
        expect(cardFromCell(1.5)).toEqual({ error: msg });
        expect(cardFromCell(-5)).toEqual({ error: msg });
    });
});

describe('parseImportRows (B12c)', () => {
    const ctx = () => ({
        existingCodes: new Set(['req01', 'admin']), // lower-case: SQL Server compares case-insensitively
        departments: new Map([
            ['prod1', { id: 1, code: 'PROD1' }],
            ['mt', { id: 2, code: 'MT' }],
        ]), // lower-case code → active department (code as stored)
        cardHolders: new Map([['1192853835', { employeeCode: 'req01', name: 'คนแจ้ง' }]]),
    });
    const row = (n, over = {}) => ({ row: n, employeeCode: `E${n}`, name: `คน ${n}`, department: 'PROD1', roles: 'REQUESTER', cardNo: null, ...over });

    it('a good row → new with resolved department + roles', () => {
        const [r] = parseImportRows([row(2, { cardNo: 157616269 })], ctx());
        expect(r).toEqual({
            row: 2,
            employeeCode: 'E2',
            name: 'คน 2',
            departmentCode: 'PROD1',
            departmentId: 1,
            roles: ['REQUESTER'],
            cardNo: '0157616269',
            cardPadded: true,
            status: 'new',
            message: 'เติม 0 หน้าเลขบัตรให้ครบ 10 หลัก',
        });
    });

    it('department code matches case-insensitively (shown as stored); a number cell code is read as text', () => {
        const [a, b] = parseImportRows([row(2, { department: 'mt' }), row(3, { employeeCode: 1001 })], ctx());
        expect(a.departmentId).toBe(2);
        expect(a.departmentCode).toBe('MT');
        expect(b.employeeCode).toBe('1001');
        expect(b.status).toBe('new');
    });

    it('an existing employee code is skipped (whatever case), nothing else checked', () => {
        const [r] = parseImportRows([row(2, { employeeCode: 'REQ01', department: 'NOPE' })], ctx());
        expect(r.status).toBe('skip');
        expect(r.message).toBe('มีในระบบแล้ว — ไม่แก้ไข');
    });

    it('the same code twice in the file → later rows are errors', () => {
        const out = parseImportRows([row(2, { employeeCode: 'X1' }), row(3, { employeeCode: 'x1' })], ctx());
        expect(out[0].status).toBe('new');
        expect(out[1]).toMatchObject({ status: 'error', message: 'รหัสพนักงานซ้ำกับแถว 2' });
    });

    it('user rules come from validateUserInput (code format, name, department required unless ADMIN only)', () => {
        const out = parseImportRows(
            [
                row(2, { employeeCode: 'ก1' }),
                row(3, { employeeCode: '' }),
                row(4, { name: '  ' }),
                row(5, { department: '' }),
                row(6, { department: '', roles: 'Admin' }),
            ],
            ctx()
        );
        expect(out[0].message).toMatch(/^รหัสพนักงานใช้ได้เฉพาะ/);
        expect(out[1].message).toBe('กรุณากรอกรหัสพนักงาน');
        expect(out[2].message).toBe('กรุณากรอกชื่อ');
        expect(out[3].message).toMatch(/^กรุณาเลือกแผนก/);
        expect(out[4]).toMatchObject({ status: 'new', departmentId: null, departmentCode: null, roles: ['ADMIN'] });
    });

    it('unknown department / role → error naming it', () => {
        const out = parseImportRows([row(2, { department: 'QA' }), row(3, { roles: 'Boss' })], ctx());
        expect(out[0]).toMatchObject({ status: 'error', message: 'ไม่พบแผนก QA (หรือถูกลบแล้ว)' });
        expect(out[1]).toMatchObject({ status: 'error', message: 'ไม่รู้จัก Role: Boss' });
    });

    it('card problems: bad format, held by someone, twice in the file', () => {
        const out = parseImportRows(
            [row(2, { cardNo: '12' }), row(3, { cardNo: '1192853835' }), row(4, { cardNo: '0000000777' }), row(5, { cardNo: 777 })],
            ctx()
        );
        expect(out[0]).toMatchObject({ status: 'error', message: 'เลขบัตรต้องเป็นตัวเลข 10 หลัก' });
        expect(out[1]).toMatchObject({ status: 'error', message: 'บัตรนี้ใช้งานอยู่กับ req01 · คนแจ้ง' });
        expect(out[2].status).toBe('new');
        expect(out[3]).toMatchObject({ status: 'error', message: 'เลขบัตรซ้ำกับแถว 4' });
    });

    it('a row with an error does not claim its code / card for later rows', () => {
        const out = parseImportRows([row(2, { employeeCode: 'X1', department: 'QA', cardNo: '0000000777' }), row(3, { employeeCode: 'X1', cardNo: '0000000777' })], ctx());
        expect(out[0].status).toBe('error');
        expect(out[1].status).toBe('new');
    });
});

describe('importSummary / limits', () => {
    it('counts by status', () => {
        expect(importSummary([{ status: 'new' }, { status: 'new' }, { status: 'skip' }, { status: 'error' }])).toEqual({ total: 4, new: 2, skip: 1, error: 1 });
    });

    it('limits and template columns', () => {
        expect(IMPORT_MAX).toBe(500);
        expect(TEMPLATE_COLUMNS.map((c) => c.header)).toEqual(['รหัสพนักงาน', 'ชื่อ', 'รหัสแผนก', 'Role', 'เลขบัตร']);
    });
});

describe('templateSheets (แม่แบบ + ชีตอ้างอิง)', () => {
    const depts = [
        { code: 'PROD2', name: 'ผลิต 2' },
        { code: 'MT', name: 'ซ่อมบำรุง' },
        { code: 'OFC', name: 'สำนักงาน' },
    ];

    it('fill sheet comes first (import reads worksheets[0]) with the import columns', () => {
        const [fill] = templateSheets(depts);
        expect(fill.name).toBe('นำเข้าผู้ใช้');
        expect(fill.columns).toBe(TEMPLATE_COLUMNS);
        expect(fill.rows).toHaveLength(1); // one example row
    });

    it('departments sheet lists the given departments sorted by code', () => {
        const dept = templateSheets(depts).find((s) => s.name === 'รหัสแผนก');
        expect(dept.rows).toEqual([
            { code: 'MT', name: 'ซ่อมบำรุง' },
            { code: 'OFC', name: 'สำนักงาน' },
            { code: 'PROD2', name: 'ผลิต 2' },
        ]);
    });

    it('example row uses a real department code when there is one', () => {
        expect(templateSheets(depts)[0].rows[0].department).toBe('MT');
        expect(templateSheets([])[0].rows[0].department).toBe('PROD1');
    });

    it('roles sheet has every role, and each label it shows imports back to that role', () => {
        const roles = templateSheets(depts).find((s) => s.name === 'Role');
        expect(roles.rows.map((r) => r.code)).toEqual(['REQUESTER', 'REQUESTER_LEAD', 'TECHNICIAN', 'LEADER', 'SUPERVISOR', 'ADMIN']);
        for (const r of roles.rows) expect(parseRoles(r.label)).toEqual({ ok: true, roles: [r.code] });
    });
});
