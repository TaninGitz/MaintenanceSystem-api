const { reportFilter, machineScope, kpi, downtimeBy, componentBreakdown, pareto, manHourByTech, exportSheets } = require('../repairReport');

const T = (hhmm, day = '2026-11-10') => new Date(`${day}T${hhmm}:00+07:00`);
const M1 = { id: 1, code: 'M-PRESS-01', name: 'Press 1' };
const M2 = { id: 2, code: 'M-WELD-01', name: 'Weld 1' };
const D1 = { id: 10, code: 'PROD1', name: 'ผลิต 1' };
const L1 = { id: 5, code: 'A1', name: 'Press', department: D1 };
const L2 = { id: 6, code: 'B2', name: 'Weld', department: null };

// a finished Line stop by default
const row = (over = {}) => ({
    id: 1,
    impact: 'LINE_STOP',
    status: 'CLOSED',
    reportedAt: T('08:00'),
    firstAssignedAt: T('08:05'),
    lastDoneAt: T('09:00'),
    downtimeNetMin: 60,
    machine: M1,
    line: L1,
    actualComponent: null,
    symptomCode: null,
    symptomOther: null,
    causeCode: null,
    causeOther: null,
    actionCode: null,
    actionOther: null,
    ...over,
});

describe('reportFilter (scope + filters — B11)', () => {
    const ALL = { id: 7, departmentId: 10, permissions: ['report.view.all'] };
    const DEPT = { id: 7, departmentId: 10, permissions: ['report.view.dept'] };

    it('view.all: no scope, never cancelled', () => {
        expect(reportFilter({}, ALL)).toEqual({ ok: true, value: [{ status: { not: 'CANCELLED' } }] });
    });

    it('view.dept: reported by the department OR on a line of the department (like repair scopeWhere)', () => {
        const r = reportFilter({}, DEPT).value;
        expect(r).toContainEqual({ OR: [{ departmentId: 10 }, { line: { departmentId: 10 } }] });
    });

    it('B25: view.dept with extra departments → any of them (reporter or line owner)', () => {
        const r = reportFilter({}, { ...DEPT, departmentIds: [10, 20] }).value;
        expect(r).toContainEqual({ OR: [{ departmentId: { in: [10, 20] } }, { line: { departmentId: { in: [10, 20] } } }] });
    });

    it('B25: machineScope (MTBF) with extra departments → their lines', () => {
        expect(machineScope({}, { ...DEPT, departmentIds: [10, 20] }).AND).toContainEqual({ line: { departmentId: { in: [10, 20] } } });
        expect(machineScope({}, DEPT).AND).toContainEqual({ line: { departmentId: 10 } });
        expect(machineScope({}, { ...DEPT, departmentId: null }).AND).toContainEqual({ id: -1 });
    });

    it('view.dept without a department sees nothing', () => {
        const r = reportFilter({}, { id: 7, departmentId: null, permissions: ['report.view.dept'] }).value;
        expect(r).toContainEqual({ id: -1 });
    });

    it('no report permission at all sees nothing', () => {
        expect(reportFilter({}, { id: 7, departmentId: 10, permissions: [] }).value).toContainEqual({ id: -1 });
    });

    it('line / machine / impact / department filters (unknown ignored)', () => {
        const r = reportFilter({ lineId: '5', machineId: '2', impact: 'QUALITY', departmentId: '10' }, ALL).value;
        expect(r).toEqual([
            { status: { not: 'CANCELLED' } },
            { lineId: 5 },
            { machineId: 2 },
            { impact: 'QUALITY' },
            { OR: [{ departmentId: 10 }, { line: { departmentId: 10 } }] },
        ]);
        expect(reportFilter({ lineId: 'x', machineId: '0', impact: 'BOOM', departmentId: '-1' }, ALL).value).toEqual([{ status: { not: 'CANCELLED' } }]);
    });

    it('reported date range = whole Bangkok days', () => {
        const r = reportFilter({ from: '2026-11-01', to: '2026-11-30' }, ALL).value;
        expect(r).toContainEqual({ reportedAt: { gte: new Date('2026-10-31T17:00:00Z'), lt: new Date('2026-11-30T17:00:00Z') } });
    });

    it('bad dates → error', () => {
        expect(reportFilter({ from: '2026-13-01' }, ALL).ok).toBe(false);
        expect(reportFilter({ from: '2026-11-10', to: '2026-11-01' }, ALL).ok).toBe(false);
    });
});

describe('kpi', () => {
    const now = T('12:00');

    it('empty → zeros and nulls (no divide by zero)', () => {
        expect(kpi([], now, 10)).toEqual({
            total: 0,
            lineStop: 0,
            lineStopDone: 0,
            stillStopped: 0,
            downtimeMin: 0,
            mttrMin: null,
            responded: 0,
            responseAvgMin: null,
            responseOver: 0,
            waitingOver: 0,
            targetMin: 10,
        });
    });

    it('Downtime / MTTR = finished Line stops only (downtimeNetMin), still stopped counted apart', () => {
        const k = kpi(
            [
                row({ downtimeNetMin: 60 }),
                row({ id: 2, downtimeNetMin: 31 }),
                row({ id: 3, impact: 'ABNORMAL', downtimeNetMin: 500 }), // not a Line stop → no Downtime KPI
                row({ id: 4, status: 'IN_PROGRESS', lastDoneAt: null, downtimeNetMin: null }), // still stopped
                row({ id: 5, status: 'REWORK', downtimeNetMin: 20 }), // reworked: lastDoneAt kept → counts (latest DONE)
            ],
            now,
            10,
        );
        expect(k.total).toBe(5);
        expect(k.lineStop).toBe(4);
        expect(k.lineStopDone).toBe(3);
        expect(k.stillStopped).toBe(1);
        expect(k.downtimeMin).toBe(111);
        expect(k.mttrMin).toBe(37);
    });

    it('MTTR rounds to whole minutes', () => {
        expect(kpi([row({ downtimeNetMin: 10 }), row({ id: 2, downtimeNetMin: 15 })], now, 10).mttrMin).toBe(13);
    });

    it('a finished Line stop with a null cache counts as 0, not NaN', () => {
        const k = kpi([row({ downtimeNetMin: null })], now, 10);
        expect(k.downtimeMin).toBe(0);
        expect(k.mttrMin).toBe(0);
    });

    it('Response: average of taken requests (real time, every impact); over = strictly more than the target', () => {
        const k = kpi(
            [
                row({ firstAssignedAt: T('08:10') }), // exactly 10 → on target
                row({ id: 2, impact: 'QUALITY', firstAssignedAt: T('08:20') }), // 20 → over
                row({ id: 3, firstAssignedAt: T('08:00') }), // 0
            ],
            now,
            10,
        );
        expect(k.responded).toBe(3);
        expect(k.responseAvgMin).toBe(10);
        expect(k.responseOver).toBe(1);
        expect(k.waitingOver).toBe(0);
    });

    it('nobody took it yet and it already waited past the target → over (and counted as waiting)', () => {
        const k = kpi(
            [
                row({ status: 'OPEN', firstAssignedAt: null, lastDoneAt: null, downtimeNetMin: null, reportedAt: T('11:40') }), // 20 min
                row({ id: 2, status: 'OPEN', firstAssignedAt: null, lastDoneAt: null, downtimeNetMin: null, reportedAt: T('11:55') }), // 5 min
            ],
            now,
            10,
        );
        expect(k.responseOver).toBe(1);
        expect(k.waitingOver).toBe(1);
        expect(k.responded).toBe(0);
        expect(k.responseAvgMin).toBeNull();
    });

    it('cancelled rows are ignored even if passed in', () => {
        expect(kpi([row({ status: 'CANCELLED' })], now, 10).total).toBe(0);
    });
});

describe('downtimeBy', () => {
    const rows = [
        row({ downtimeNetMin: 30 }),
        row({ id: 2, downtimeNetMin: 90, machine: M2, line: L2 }),
        row({ id: 3, downtimeNetMin: 20 }),
        row({ id: 4, impact: 'ABNORMAL', downtimeNetMin: 999 }), // ignored
        row({ id: 5, status: 'ON_HOLD', lastDoneAt: null, downtimeNetMin: null }), // still stopped → ignored
    ];

    it('by machine, biggest first, with count', () => {
        expect(downtimeBy(rows, 'machine')).toEqual([
            { id: 2, code: 'M-WELD-01', name: 'Weld 1', downtimeMin: 90, count: 1 },
            { id: 1, code: 'M-PRESS-01', name: 'Press 1', downtimeMin: 50, count: 2 },
        ]);
    });

    it('by line', () => {
        expect(downtimeBy(rows, 'line').map((x) => [x.code, x.downtimeMin])).toEqual([
            ['B2', 90],
            ['A1', 50],
        ]);
    });

    it('by department = the line owner; a line without one groups under id null', () => {
        expect(downtimeBy(rows, 'department')).toEqual([
            { id: null, code: null, name: null, downtimeMin: 90, count: 1 },
            { id: 10, code: 'PROD1', name: 'ผลิต 1', downtimeMin: 50, count: 2 },
        ]);
    });

    it('ties → more stops first, then code', () => {
        const r = downtimeBy([row({ downtimeNetMin: 10, machine: M2 }), row({ id: 2, downtimeNetMin: 5 }), row({ id: 3, downtimeNetMin: 5 })], 'machine');
        expect(r.map((x) => x.code)).toEqual(['M-PRESS-01', 'M-WELD-01']);
        const r2 = downtimeBy([row({ downtimeNetMin: 10, machine: M2 }), row({ id: 2, downtimeNetMin: 10 })], 'machine');
        expect(r2.map((x) => x.code)).toEqual(['M-PRESS-01', 'M-WELD-01']);
    });
});

describe('componentBreakdown (drill down per machine)', () => {
    it('groups finished Line stops by actual component per machine; unknown component = id null', () => {
        const C1 = { id: 100, name: 'ชุดซีล' };
        const r = componentBreakdown([
            row({ downtimeNetMin: 30, actualComponent: C1 }),
            row({ id: 2, downtimeNetMin: 50 }),
            row({ id: 3, downtimeNetMin: 15, actualComponent: C1 }),
            row({ id: 4, downtimeNetMin: 5, machine: M2 }),
            row({ id: 5, impact: 'QUALITY', downtimeNetMin: 99, actualComponent: C1 }), // ignored
        ]);
        expect(r).toEqual({
            1: [
                { id: null, name: null, downtimeMin: 50, count: 1 },
                { id: 100, name: 'ชุดซีล', downtimeMin: 45, count: 2 },
            ],
            2: [{ id: null, name: null, downtimeMin: 5, count: 1 }],
        });
    });
});

describe('pareto', () => {
    const LEAK = { id: 1, code: 'S01', name: 'รั่ว' };
    const NOISE = { id: 2, code: 'S02', name: 'เสียงดัง' };
    const HOT = { id: 3, code: 'S03', name: 'ร้อน' };

    it('count desc, % and cumulative % (last = 100), typed-in text = "other" kept last, unset counted apart', () => {
        const r = pareto(
            [
                row({ symptomCode: LEAK }),
                row({ id: 2, symptomCode: LEAK }),
                row({ id: 3, symptomCode: LEAK }),
                row({ id: 4, symptomCode: NOISE }),
                row({ id: 5, symptomOther: 'ไฟดับ' }),
                row({ id: 6, symptomOther: 'ควัน' }),
                row({ id: 7, symptomOther: 'ควัน', impact: 'ABNORMAL' }), // every impact counts
                row({ id: 8 }), // not coded
                row({ id: 9, symptomCode: HOT, status: 'CANCELLED' }), // ignored
            ],
            'SYMPTOM',
        );
        expect(r.total).toBe(7);
        expect(r.unspecified).toBe(1);
        expect(r.items).toEqual([
            { id: 1, code: 'S01', name: 'รั่ว', count: 3, pct: 42.9, cumPct: 42.9 },
            { id: 2, code: 'S02', name: 'เสียงดัง', count: 1, pct: 14.3, cumPct: 57.1 },
            { id: null, code: null, name: null, other: true, count: 3, pct: 42.9, cumPct: 100 },
        ]);
    });

    it('cause / action read their own fields; a code wins over typed text', () => {
        const C = { id: 9, code: 'C01', name: 'สึกหรอ' };
        expect(pareto([row({ causeCode: C, causeOther: 'x' })], 'CAUSE').items).toEqual([{ id: 9, code: 'C01', name: 'สึกหรอ', count: 1, pct: 100, cumPct: 100 }]);
        expect(pareto([row({ actionOther: 'เปลี่ยน' })], 'ACTION').items[0].other).toBe(true);
    });

    it('ties → code order', () => {
        const r = pareto([row({ symptomCode: NOISE }), row({ id: 2, symptomCode: LEAK })], 'SYMPTOM');
        expect(r.items.map((x) => x.code)).toEqual(['S01', 'S02']);
    });

    it('empty → no items', () => {
        expect(pareto([], 'SYMPTOM')).toEqual({ items: [], total: 0, unspecified: 0 });
    });
});

describe('manHourByTech', () => {
    const A = { id: 1, name: 'ช่าง A', employeeCode: 'T1' };
    const B = { id: 2, name: 'ช่าง B', employeeCode: 'T2' };
    const now = T('12:00');

    it('per person, biggest first; open logs run to now; jobs = distinct requests', () => {
        const r = manHourByTech(
            [
                { userId: 1, user: A, requestId: 10, startedAt: T('08:00'), endedAt: T('08:30') },
                { userId: 1, user: A, requestId: 10, startedAt: T('09:00'), endedAt: T('09:10') },
                { userId: 2, user: B, requestId: 11, startedAt: T('10:00'), endedAt: null }, // 120 to now
                { userId: 2, user: B, requestId: 12, startedAt: T('08:00'), endedAt: T('08:01') },
            ],
            now,
        );
        expect(r).toEqual([
            { user: B, minutes: 121, jobs: 2 },
            { user: A, minutes: 40, jobs: 1 },
        ]);
    });

    it('empty → []', () => {
        expect(manHourByTech([], now)).toEqual([]);
    });
});

describe('exportSheets', () => {
    it('one sheet per section with Thai headers; labels for null groups', () => {
        const summary = {
            range: { from: '2026-11-01', to: '2026-11-30' },
            kpi: kpi([row()], T('12:00'), 10),
            downtime: { machine: downtimeBy([row()], 'machine'), line: downtimeBy([row()], 'line'), department: downtimeBy([row({ line: L2 })], 'department') },
            pareto: { SYMPTOM: pareto([row({ symptomOther: 'x' })], 'SYMPTOM'), CAUSE: pareto([], 'CAUSE'), ACTION: pareto([], 'ACTION') },
            manHour: [{ user: { id: 1, name: 'ช่าง A', employeeCode: 'T1' }, minutes: 90, jobs: 2 }],
        };
        const s = exportSheets(summary);
        expect(s.map((x) => x.name).slice(0, 8)).toEqual(['KPI', 'Downtime ตามเครื่อง', 'Downtime ตามไลน์', 'Downtime ตามแผนก', 'Pareto อาการ', 'Pareto สาเหตุ', 'Pareto การแก้ไข', 'Man-hour']);
        expect(s[0].rows).toContainEqual({ label: 'Downtime รวม (นาที)', value: 60 });
        expect(s[0].rows).toContainEqual({ label: 'ช่วงวันที่', value: '01/Nov/2026 – 30/Nov/2026' });
        expect(s[1].rows[0]).toEqual({ code: 'M-PRESS-01', name: 'Press 1', count: 1, downtimeMin: 60, downtimeHr: 1 });
        expect(s[3].rows[0].name).toBe('ไม่ระบุแผนก');
        expect(s[4].rows[0]).toMatchObject({ name: 'อื่นๆ (พิมพ์เอง)', count: 1, pct: 100, cumPct: 100 });
        expect(s[7].rows[0]).toEqual({ employeeCode: 'T1', name: 'ช่าง A', jobs: 2, minutes: 90, hours: 1.5 });
    });
});

describe('B30 Job modify is never Downtime', () => {
    it('kpi: counted in total / response, not in Line stop / Downtime / MTTR', () => {
        const k = kpi([row({ id: 9, impact: 'MODIFY', downtimeNetMin: 300, firstAssignedAt: T('08:30') })], T('12:00'), 10);
        expect(k).toMatchObject({ total: 1, lineStop: 0, downtimeMin: 0, mttrMin: null, responded: 1, responseAvgMin: 30 });
    });
    it('downtime by machine leaves it out', () => {
        expect(downtimeBy([row({ impact: 'MODIFY', downtimeNetMin: 300 })], 'machine')).toEqual([]);
    });
});
