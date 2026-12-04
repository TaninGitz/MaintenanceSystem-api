const { listFilter, exportRow, fmtDateTime, EXPORT_MAX } = require('../repairListFilter');

const actor = { id: 7 };

describe('listFilter (list + export share one where — B9c)', () => {
    it('empty query → no conditions', () => {
        expect(listFilter({}, actor)).toEqual({ ok: true, value: [] });
    });

    it('status list (unknown dropped), line, impact, department', () => {
        const r = listFilter({ status: 'OPEN,DONE,XX', lineId: '3', impact: 'LINE_STOP', departmentId: '2' }, actor);
        expect(r.value).toEqual([{ status: { in: ['OPEN', 'DONE'] } }, { lineId: 3 }, { impact: 'LINE_STOP' }, { departmentId: 2 }]);
    });

    it('unknown impact / non-numeric ids are ignored', () => {
        expect(listFilter({ impact: 'BOOM', lineId: 'x', departmentId: '-1' }, actor).value).toEqual([]);
    });

    it('mine = reported by me or in the job; q = code / machine', () => {
        const r = listFilter({ mine: '1', q: ' M-PRESS ' }, actor).value;
        expect(r[0]).toEqual({ OR: [{ reportedById: 7 }, { assignments: { some: { userId: 7, leftAt: null } } }] });
        expect(r[1]).toEqual({ OR: [{ code: { contains: 'M-PRESS' } }, { machine: { code: { contains: 'M-PRESS' } } }, { machine: { name: { contains: 'M-PRESS' } } }] });
    });

    it('reported date range = whole Bangkok days (dateRange.bangkokDayRange)', () => {
        const r = listFilter({ from: '2026-11-01', to: '2026-11-21' }, actor).value;
        expect(r).toEqual([{ reportedAt: { gte: new Date('2026-10-31T17:00:00Z'), lt: new Date('2026-11-21T17:00:00Z') } }]);
    });

    it('bad dates → error message', () => {
        expect(listFilter({ from: '2026-02-30' }, actor)).toEqual({ ok: false, message: 'วันที่ไม่ถูกต้อง' });
        expect(listFilter({ from: '2026-11-21', to: '2026-11-01' }, actor).ok).toBe(false);
    });
});

describe('exportRow (one Excel row per request)', () => {
    const r = {
        code: 'MR-2611-0012',
        status: 'DONE',
        impact: 'LINE_STOP',
        priority: 'URGENT',
        machine: { code: 'M-PRESS-03', name: 'Press 200T' },
        line: { code: 'A1', name: 'Press' },
        department: { code: 'PROD1', name: 'ฝ่ายผลิต 1' },
        reportedBy: { name: 'ปรีชา' },
        symptomCode: { name: 'รั่ว' },
        symptomOther: null,
        actualComponent: { name: 'ซีล' },
        causeCode: null,
        causeOther: 'สึกหรอมาก',
        actionCode: { name: 'เปลี่ยน' },
        actionOther: null,
        stoppedAt: new Date('2026-11-21T02:52:00Z'),
        reportedAt: new Date('2026-11-21T02:58:00Z'),
        firstAssignedAt: new Date('2026-11-21T03:04:00Z'),
        lastDoneAt: new Date('2026-11-21T03:42:00Z'),
        closedAt: null,
        downtimeNetMin: 50,
        reworkCount: 1,
        primaryTech: { name: 'สมชาย' },
        helpers: [{ name: 'วีระ' }, { name: 'ธนา' }],
    };

    it('Thai labels, DD/MMM/YYYY HH:mm Bangkok times, minutes as numbers', () => {
        expect(exportRow(r, 43, 'BRG-6205 ลูกปืน ×2 ตัว')).toEqual({
            code: 'MR-2611-0012',
            status: 'รอยืนยัน',
            impact: 'เครื่องหยุด (Line stop)',
            priority: 'ด่วน',
            machine: 'M-PRESS-03',
            machineName: 'Press 200T',
            line: 'A1 · Press',
            department: 'PROD1 · ฝ่ายผลิต 1',
            reportedBy: 'ปรีชา',
            symptom: 'รั่ว',
            actualComponent: 'ซีล',
            cause: 'สึกหรอมาก',
            action: 'เปลี่ยน',
            partsUsed: 'BRG-6205 ลูกปืน ×2 ตัว',
            stoppedAt: '21/Nov/2026 09:52',
            reportedAt: '21/Nov/2026 09:58',
            firstAssignedAt: '21/Nov/2026 10:04',
            lastDoneAt: '21/Nov/2026 10:42',
            closedAt: '',
            responseMin: 6,
            downtimeNetMin: 50,
            reworkCount: 1,
            primaryTech: 'สมชาย',
            helpers: 'วีระ, ธนา',
            manHourMin: 43,
        });
    });

    it('not taken / no department / cancelled → blanks, not "null"', () => {
        const x = exportRow({ ...r, status: 'CANCELLED', department: null, firstAssignedAt: null, lastDoneAt: null, downtimeNetMin: null, primaryTech: null, helpers: [], symptomCode: null, symptomOther: 'อื่นๆ' }, 0);
        expect(x).toMatchObject({ partsUsed: '', status: 'ยกเลิก', department: '', firstAssignedAt: '', responseMin: '', downtimeNetMin: '', primaryTech: '', helpers: '', symptom: 'อื่นๆ' });
    });

    it('B13b: a "อะไหล่ที่ใช้" column right after การแก้ไข', () => {
        const { EXPORT_COLUMNS } = require('../repairListFilter');
        const keys = EXPORT_COLUMNS.map((c) => c.key);
        expect(keys[keys.indexOf('action') + 1]).toBe('partsUsed');
        expect(EXPORT_COLUMNS.find((c) => c.key === 'partsUsed').header).toBe('อะไหล่ที่ใช้');
    });

    it('fmtDateTime crosses midnight in Bangkok; EXPORT_MAX guards huge files', () => {
        expect(fmtDateTime(new Date('2026-12-31T17:30:00Z'))).toBe('01/Jan/2027 00:30');
        expect(fmtDateTime(null)).toBe('');
        expect(EXPORT_MAX).toBe(5000);
    });
});

describe('B30 Job modify', () => {
    it('filter + Thai label in the export', () => {
        expect(listFilter({ impact: 'MODIFY' }, actor).value).toEqual([{ impact: 'MODIFY' }]);
        expect(exportRow({ code: 'MR-2612-0001', status: 'OPEN', impact: 'MODIFY', priority: 'NORMAL', reworkCount: 0 }, 0, '').impact).toBe('Job modify (ติดตั้ง/ดัดแปลง)');
    });
});
