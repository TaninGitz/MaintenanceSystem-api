const { mtbfPeriod, machineScope, mtbf, repeatFailures, componentAccuracy, backlog } = require('../repairReport');

const T = (hhmm, day = '2026-11-10') => new Date(`${day}T${hhmm}:00+07:00`);
const L1 = { id: 5, code: 'A1', name: 'Press', department: null };
const L2 = { id: 6, code: 'B2', name: 'Weld', department: null };
const M1 = { id: 1, code: 'M-PRESS-01', name: 'Press 1' };
const M2 = { id: 2, code: 'M-PRESS-02', name: 'Press 2' };
const M3 = { id: 3, code: 'M-WELD-01', name: 'Weld 1' };
const machines = [
    { ...M1, line: L1 },
    { ...M2, line: L1 },
    { ...M3, line: L2 },
];
// tree on M1: 100 ระบบไฮดรอลิก › 101 ปั๊ม › 102 ซีล ; 200 มอเตอร์
const C = {
    100: { id: 100, name: 'ระบบไฮดรอลิก', parentId: null, parent: null },
    101: { id: 101, name: 'ปั๊ม', parentId: 100, parent: { id: 100, name: 'ระบบไฮดรอลิก', parentId: null, parent: null } },
    102: { id: 102, name: 'ซีล', parentId: 101, parent: { id: 101, name: 'ปั๊ม', parentId: 100, parent: { id: 100, name: 'ระบบไฮดรอลิก' } } },
    200: { id: 200, name: 'มอเตอร์', parentId: null, parent: null },
};
let seq = 0;
const row = (over = {}) => ({
    id: ++seq,
    code: `MR-${seq}`,
    impact: 'LINE_STOP',
    status: 'CLOSED',
    reportedAt: T('08:00'),
    lastDoneAt: T('09:00'),
    downtimeNetMin: 60,
    machine: M1,
    line: L1,
    reportedComponent: null,
    actualComponent: null,
    ...over,
});

describe('mtbfPeriod (B11-later: both dates, end capped at now)', () => {
    const now = T('12:00', '2026-11-24');
    it('needs both dates', () => {
        expect(mtbfPeriod({ from: '2026-11-01' }, now)).toEqual({ ok: false, reason: 'NEED_RANGE' });
        expect(mtbfPeriod({ to: '2026-11-30' }, now)).toEqual({ ok: false, reason: 'NEED_RANGE' });
        expect(mtbfPeriod({}, now)).toEqual({ ok: false, reason: 'NEED_RANGE' });
    });
    it('only for Line stop (or no impact filter)', () => {
        expect(mtbfPeriod({ from: '2026-11-01', to: '2026-11-30', impact: 'ABNORMAL' }, now)).toEqual({ ok: false, reason: 'IMPACT' });
        expect(mtbfPeriod({ from: '2026-11-01', to: '2026-11-30', impact: 'LINE_STOP' }, now).ok).toBe(true);
    });
    it('Bangkok days; a period still running ends now', () => {
        expect(mtbfPeriod({ from: '2026-11-01', to: '2026-11-30' }, now)).toEqual({ ok: true, start: T('00:00', '2026-11-01'), end: now });
        expect(mtbfPeriod({ from: '2026-10-01', to: '2026-10-31' }, now)).toEqual({ ok: true, start: T('00:00', '2026-10-01'), end: T('00:00', '2026-11-01') });
    });
    it('a period entirely in the future → FUTURE', () => {
        expect(mtbfPeriod({ from: '2026-12-01', to: '2026-12-31' }, now)).toEqual({ ok: false, reason: 'FUTURE' });
    });
});

describe('machineScope (which machines MTBF covers — same scope as the report)', () => {
    const ALL = { departmentId: 10, permissions: ['report.view.all'] };
    const DEPT = { departmentId: 10, permissions: ['report.view.dept'] };
    it('view.all: active machines + filters', () => {
        expect(machineScope({}, ALL)).toEqual({ AND: [{ status: 'use' }] });
        expect(machineScope({ lineId: '5', machineId: '1', departmentId: '11' }, ALL)).toEqual({ AND: [{ status: 'use' }, { lineId: 5 }, { id: 1 }, { line: { departmentId: 11 } }] });
    });
    it('view.dept: machines on lines of my department', () => {
        expect(machineScope({}, DEPT)).toEqual({ AND: [{ status: 'use' }, { line: { departmentId: 10 } }] });
    });
    it('no report permission / no department → nothing', () => {
        expect(machineScope({}, { departmentId: null, permissions: ['report.view.dept'] })).toEqual({ AND: [{ status: 'use' }, { id: -1 }] });
    });
});

describe('mtbf (spec §8.1: (planned − net downtime) ÷ failures, Line stop, all machines in scope)', () => {
    const planned = { 5: 1000, 6: 600 };

    it('overall over every machine incl. ones that never failed; per machine sorted worst first', () => {
        const rows = [row({ downtimeNetMin: 100 }), row({ downtimeNetMin: 100 }), row({ machine: M2, downtimeNetMin: 400 })];
        const r = mtbf(machines, rows, planned);
        // planned 1000+1000+600 = 2600, downtime 600 → 2000 / 3
        expect(r).toMatchObject({ plannedMin: 2600, downtimeMin: 600, failures: 3, machines: 3, mtbfMin: 667 });
        expect(r.byMachine.map((m) => [m.code, m.failures, m.mtbfMin])).toEqual([
            ['M-PRESS-01', 2, 400],
            ['M-PRESS-02', 1, 600],
            ['M-WELD-01', 0, null],
        ]);
    });

    it('only Line stops count; cancelled never; still stopped = a failure without downtime yet', () => {
        const rows = [row({ impact: 'ABNORMAL' }), row({ status: 'CANCELLED' }), row({ status: 'IN_PROGRESS', lastDoneAt: null, downtimeNetMin: null })];
        const r = mtbf(machines, rows, planned);
        expect(r).toMatchObject({ failures: 1, downtimeMin: 0, mtbfMin: 2600 });
    });

    it('a machine outside the list (inactive now) that failed in scope is added with its line', () => {
        const M9 = { id: 9, code: 'M-OLD', name: 'Old' };
        const r = mtbf(machines, [row({ machine: M9, line: L2, downtimeNetMin: 0 })], planned);
        expect(r.machines).toBe(4);
        expect(r.byMachine[0]).toMatchObject({ code: 'M-OLD', failures: 1, plannedMin: 600, mtbfMin: 600 });
    });

    it('no failures → mtbfMin null; uptime never negative', () => {
        expect(mtbf(machines, [], planned).mtbfMin).toBeNull();
        expect(mtbf(machines, [row({ downtimeNetMin: 5000 })], planned).byMachine[0].mtbfMin).toBe(0);
    });
});

describe('repeatFailures (machine › component ≥ N per Bangkok month)', () => {
    it('actual component, else the reported one; per month; N threshold; path + codes', () => {
        const rows = [
            row({ actualComponent: C[101] }),
            row({ actualComponent: C[101], reportedAt: T('23:30', '2026-11-30') }),
            row({ status: 'OPEN', lastDoneAt: null, reportedComponent: C[101] }), // not repaired yet → reported
            row({ actualComponent: C[101], reportedAt: T('00:30', '2026-12-01') }), // next month
            row({ actualComponent: C[200] }),
            row({ actualComponent: C[101], status: 'CANCELLED' }),
            row({}), // no component → not counted
        ];
        const r = repeatFailures(rows, 3);
        expect(r).toHaveLength(1);
        expect(r[0]).toMatchObject({ month: '2026-11', machine: M1, component: { id: 101, path: 'ระบบไฮดรอลิก › ปั๊ม' }, count: 3 });
        expect(r[0].codes).toHaveLength(3);
        expect(repeatFailures(rows, 2)).toHaveLength(1);
        expect(repeatFailures(rows, 1)).toHaveLength(3);
    });

    it('every impact counts; same component id on another machine is a separate group', () => {
        const rows = [row({ impact: 'QUALITY', actualComponent: C[200] }), row({ impact: 'ABNORMAL', actualComponent: C[200] }), row({ machine: M2, actualComponent: C[200] })];
        expect(repeatFailures(rows, 2).map((g) => [g.machine.id, g.count])).toEqual([[1, 2]]);
    });

    it('sorted newest month first, then most failures', () => {
        const rows = [...Array(3)].map(() => row({ actualComponent: C[200], reportedAt: T('08:00', '2026-10-05') })).concat([...Array(4)].map(() => row({ actualComponent: C[101] })), [...Array(3)].map(() => row({ actualComponent: C[102] })));
        expect(repeatFailures(rows, 3).map((g) => [g.month, g.component.id])).toEqual([
            ['2026-11', 101],
            ['2026-11', 102],
            ['2026-10', 200],
        ]);
    });
});

describe('componentAccuracy (reported vs actual — spec §11)', () => {
    it('exact / near (reported is parent or grandparent) / different / unspecified, repaired only', () => {
        const rows = [
            row({ reportedComponent: C[101], actualComponent: C[101] }),
            row({ reportedComponent: C[100], actualComponent: C[101] }), // parent
            row({ reportedComponent: C[100], actualComponent: C[102] }), // grandparent
            row({ reportedComponent: C[102], actualComponent: C[101] }), // child reported → different
            row({ reportedComponent: C[200], actualComponent: C[101] }),
            row({ reportedComponent: null, actualComponent: C[200] }),
            row({ reportedComponent: C[200], actualComponent: null }), // not repaired yet → skip
            row({ reportedComponent: C[200], actualComponent: C[200], status: 'CANCELLED' }),
        ];
        const r = componentAccuracy(rows);
        expect(r).toMatchObject({ total: 6, exact: 1, near: 2, different: 2, unspecified: 1 });
        expect(r.pct).toEqual({ exact: 16.7, near: 33.3, different: 33.3, unspecified: 16.7 });
    });

    it('top mismatches: pairs per machine, most first, max 10', () => {
        const rows = [
            row({ reportedComponent: C[200], actualComponent: C[101] }),
            row({ reportedComponent: C[200], actualComponent: C[101] }),
            row({ reportedComponent: C[102], actualComponent: C[200] }),
            ...[...Array(12)].map((_, i) => row({ machine: { id: 50 + i, code: `X${i}`, name: 'x' }, reportedComponent: { id: 300 + i, name: 'a', parentId: null, parent: null }, actualComponent: { id: 400 + i, name: 'b', parentId: null, parent: null } })),
        ];
        const r = componentAccuracy(rows);
        expect(r.topMismatches).toHaveLength(10);
        expect(r.topMismatches[0]).toMatchObject({ machine: M1, reported: { id: 200, path: 'มอเตอร์' }, actual: { id: 101, path: 'ระบบไฮดรอลิก › ปั๊ม' }, count: 2 });
    });

    it('empty → zeros, pct null', () => {
        expect(componentAccuracy([])).toEqual({ total: 0, exact: 0, near: 0, different: 0, unspecified: 0, pct: null, topMismatches: [] });
    });
});

describe('backlog (snapshot now: per status count / avg / max time in status, 10 oldest)', () => {
    const now = T('12:00', '2026-11-24');
    const open = (over) => ({ id: ++seq, code: `MR-${seq}`, impact: 'ABNORMAL', machine: M1, line: L1, ...over });

    it('statuses in workflow order, minutes in the current status; oldest by report time', () => {
        const rows = [
            open({ status: 'OPEN', reportedAt: T('11:00', '2026-11-24'), statusSince: T('11:00', '2026-11-24') }),
            open({ status: 'OPEN', reportedAt: T('11:30', '2026-11-24'), statusSince: T('11:30', '2026-11-24') }),
            open({ status: 'ON_HOLD', reportedAt: T('08:00', '2026-11-20'), statusSince: T('12:00', '2026-11-23') }),
            open({ status: 'DONE', reportedAt: T('09:00', '2026-11-24'), statusSince: T('10:00', '2026-11-24') }),
        ];
        const r = backlog(rows, now);
        expect(r.total).toBe(4);
        expect(r.byStatus).toEqual([
            { status: 'OPEN', count: 2, avgMin: 45, maxMin: 60 },
            { status: 'ON_HOLD', count: 1, avgMin: 1440, maxMin: 1440 },
            { status: 'DONE', count: 1, avgMin: 120, maxMin: 120 },
        ]);
        expect(r.oldest.map((o) => [o.status, o.ageMin, o.inStatusMin])).toEqual([
            ['ON_HOLD', 4 * 1440 + 240, 1440],
            ['DONE', 180, 120],
            ['OPEN', 60, 60],
            ['OPEN', 30, 30],
        ]);
    });

    it('closed / cancelled are not backlog; statusSince missing → reportedAt; max 10 oldest', () => {
        const rows = [open({ status: 'CLOSED', reportedAt: T('08:00'), statusSince: T('08:00') }), ...[...Array(12)].map((_, i) => open({ status: 'OPEN', reportedAt: new Date(now.getTime() - (i + 1) * 60000), statusSince: null }))];
        const r = backlog(rows, now);
        expect(r.total).toBe(12);
        expect(r.oldest).toHaveLength(10);
        expect(r.oldest[0].inStatusMin).toBe(12);
    });

    it('nothing open → empty', () => {
        expect(backlog([], now)).toEqual({ total: 0, byStatus: [], oldest: [] });
    });
});

describe('exportSheets — B11-later sheets', () => {
    const { kpi, pareto, exportSheets } = require('../repairReport');
    const base = {
        range: { from: '2026-11-01', to: '2026-11-30' },
        kpi: kpi([], T('12:00'), 10),
        downtime: { machine: [], line: [], department: [] },
        pareto: { SYMPTOM: pareto([], 'SYMPTOM'), CAUSE: pareto([], 'CAUSE'), ACTION: pareto([], 'ACTION') },
        manHour: [],
    };

    it('MTBF in KPI + 4 new sheets', () => {
        const rows = [row({ actualComponent: C[101], reportedComponent: C[100] }), row({ actualComponent: C[101], reportedComponent: C[200] }), row({ actualComponent: C[101] })];
        const s = exportSheets({
            ...base,
            mtbf: { available: true, ...mtbf(machines, rows, { 5: 3000, 6: 600 }) },
            repeat: { minCount: 3, groups: repeatFailures(rows, 3) },
            backlog: backlog([{ id: 1, code: 'MR-9', status: 'OPEN', impact: 'ABNORMAL', machine: M1, line: L1, reportedAt: T('11:00'), statusSince: T('11:00') }], T('12:00')),
            accuracy: componentAccuracy(rows),
        });
        expect(s.map((x) => x.name).slice(8)).toEqual(['MTBF ตามเครื่อง', 'จุดที่เสียซ้ำ', 'งานค้าง', 'จุดที่แจ้งเทียบจุดจริง']);
        expect(s[0].rows).toContainEqual({ label: 'MTBF (นาที)', value: Math.round((3000 + 3000 + 600 - 180) / 3) });
        expect(s[8].rows[0]).toMatchObject({ code: 'M-PRESS-01', line: 'A1', failures: 3, mtbfMin: 940 });
        expect(s[9].rows[0]).toMatchObject({ month: '2026-11', machine: 'M-PRESS-01', component: 'ระบบไฮดรอลิก › ปั๊ม', count: 3 });
        expect(s[10].rows[0]).toMatchObject({ code: 'MR-9', status: 'OPEN', machine: 'M-PRESS-01', ageMin: 60 });
        expect(s[11].rows.slice(0, 4).map((x) => [x.label, x.count])).toEqual([['ตรงกัน', 0], ['ใกล้เคียง (แจ้งระดับแม่)', 1], ['ต่างกัน', 1], ['ผู้แจ้งไม่ได้ระบุ', 1]]);
        expect(s[11].rows[4]).toMatchObject({ label: 'M-PRESS-01 · มอเตอร์ → ระบบไฮดรอลิก › ปั๊ม', count: 1 });
    });

    it('MTBF unavailable → reason text in KPI, empty MTBF sheet', () => {
        const s = exportSheets({ ...base, mtbf: { available: false, reason: 'NEED_RANGE' }, repeat: { minCount: 3, groups: [] }, backlog: backlog([], T('12:00')), accuracy: componentAccuracy([]) });
        expect(s[0].rows).toContainEqual({ label: 'MTBF (นาที)', value: 'ต้องเลือกช่วงวันที่ครบ' });
        expect(s[8].rows).toEqual([]);
    });
});
