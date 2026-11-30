const { partsUsage, partsWaiting, holdRoundMinutes, partsSheets } = require('../partsReport');

const BRG = { id: 1, code: 'BRG', name: 'ลูกปืน', unit: 'ตัว' };
const BELT = { id: 2, code: 'BELT', name: 'สายพาน', unit: 'เส้น' };
const M1 = { id: 11, code: 'M-01', name: 'Press 1' };
const M2 = { id: 12, code: 'M-02', name: 'Press 2' };
const used = (sparePart, qty, extra = {}) => ({ kind: 'USED', statusLogId: null, sparePartId: sparePart?.id ?? null, sparePart, partOther: null, unitOther: null, qty: String(qty), ...extra });
const other = (name, unit, qty, kind = 'USED', statusLogId = null) => ({ kind, statusLogId, sparePartId: null, sparePart: null, partOther: name, unitOther: unit, qty: String(qty) });
const waiting = (sparePart, qty, statusLogId) => ({ kind: 'WAITING', statusLogId, sparePartId: sparePart.id, sparePart, partOther: null, unitOther: null, qty: String(qty) });

describe('partsUsage (B13c — used parts, ranked by number of requests)', () => {
    const rows = [
        { id: 1, machine: M1, parts: [used(BRG, 2), used(BELT, 1)] },
        { id: 2, machine: M1, parts: [used(BRG, 1)] },
        { id: 3, machine: M2, parts: [used(BRG, 4), other('โอริง', 'ชิ้น', 1)] },
        { id: 4, machine: M2, parts: [other('O-ring ', 'ชิ้น', 2), other('โอริง', 'ชิ้น', 1), waiting(BELT, 9, 5)] },
        { id: 5, machine: M2, parts: [] },
    ];

    it('one row per part (master + อื่นๆ in one ranking: requests, then qty): total qty, requests, machines — waiting rows ignored', () => {
        const out = partsUsage(rows);
        expect(out.map((p) => [p.code, p.name, p.unit, p.qty, p.requests, p.machines])).toEqual([
            ['BRG', 'ลูกปืน', 'ตัว', 7, 3, 2],
            [null, 'โอริง', 'ชิ้น', 2, 2, 1],
            [null, 'O-ring', 'ชิ้น', 2, 1, 1],
            ['BELT', 'สายพาน', 'เส้น', 1, 1, 1],
        ]);
    });

    it('"อื่นๆ" groups by name + unit ignoring case/space and is flagged', () => {
        const out = partsUsage([{ id: 1, machine: M1, parts: [other('O-Ring', 'ชิ้น', 1)] }, { id: 2, machine: M1, parts: [other('o-ring', 'ชิ้น', 1.5)] }]);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ other: true, code: null, name: 'O-Ring', qty: 2.5, requests: 2 });
    });

    it('ties on requests → more qty first, then code / name', () => {
        const out = partsUsage([{ id: 1, machine: M1, parts: [used(BELT, 1), used(BRG, 3)] }]);
        expect(out.map((p) => p.code)).toEqual(['BRG', 'BELT']);
    });

    it('byMachine drill-down, by requests then qty', () => {
        const brg = partsUsage(rows).find((p) => p.code === 'BRG');
        expect(brg.byMachine).toEqual([
            { machine: M1, qty: 3, requests: 2 },
            { machine: M2, qty: 4, requests: 1 },
        ]);
    });

    it('nothing used → empty', () => expect(partsUsage([{ id: 1, machine: M1, parts: [] }])).toEqual([]));
});

describe('holdRoundMinutes', () => {
    it('ON_HOLD → next log (whatever it is), or now when still on hold; real minutes', () => {
        const logs = [
            { id: 1, toStatus: 'IN_PROGRESS', at: new Date('2026-11-30T01:00:00Z') },
            { id: 2, toStatus: 'ON_HOLD', at: new Date('2026-11-30T02:00:00Z') },
            { id: 3, toStatus: 'IN_PROGRESS', at: new Date('2026-11-30T03:30:00Z') },
            { id: 4, toStatus: 'ON_HOLD', at: new Date('2026-11-30T04:00:00Z') },
        ];
        const m = holdRoundMinutes(logs, new Date('2026-11-30T04:45:00Z'));
        expect(m.get(2)).toBe(90);
        expect(m.get(4)).toBe(45);
        expect(m.has(1)).toBe(false);
    });

    it('logs out of order are sorted by id', () => {
        const m = holdRoundMinutes(
            [
                { id: 7, toStatus: 'IN_PROGRESS', at: new Date('2026-11-30T03:00:00Z') },
                { id: 6, toStatus: 'ON_HOLD', at: new Date('2026-11-30T02:00:00Z') },
            ],
            new Date('2026-11-30T09:00:00Z')
        );
        expect(m.get(6)).toBe(60);
    });
});

describe('partsWaiting (B13c — parts that made machines wait)', () => {
    const now = new Date('2026-11-30T10:00:00Z');
    const logs = (holds) => holds.flatMap(([id, from, to]) => [{ id, toStatus: 'ON_HOLD', at: new Date(from) }, ...(to ? [{ id: id + 1, toStatus: 'IN_PROGRESS', at: new Date(to) }] : [])]);

    it('rounds + total wait per part; one round waiting for 2 parts counts fully for each', () => {
        const rows = [
            { id: 1, machine: M1, statusLogs: logs([[10, '2026-11-30T01:00:00Z', '2026-11-30T03:00:00Z']]), parts: [waiting(BRG, 2, 10), waiting(BELT, 1, 10), used(BRG, 2)] },
            { id: 2, machine: M2, statusLogs: logs([[20, '2026-11-30T05:00:00Z', '2026-11-30T05:30:00Z'], [30, '2026-11-30T09:00:00Z', null]]), parts: [waiting(BRG, 1, 20), waiting(BRG, 1, 30), other('โอริง', 'ชิ้น', 3, 'WAITING', 30)] },
        ];
        expect(partsWaiting(rows, now).map((p) => [p.code ?? p.name, p.rounds, p.waitMin, p.requests, p.machines])).toEqual([
            ['BRG', 3, 120 + 30 + 60, 2, 2],
            ['BELT', 1, 120, 1, 1],
            ['โอริง', 1, 60, 1, 1],
        ]);
    });

    it('ties on rounds → longer wait first', () => {
        const rows = [
            { id: 1, machine: M1, statusLogs: logs([[10, '2026-11-30T01:00:00Z', '2026-11-30T01:10:00Z']]), parts: [waiting(BRG, 1, 10)] },
            { id: 2, machine: M1, statusLogs: logs([[20, '2026-11-30T02:00:00Z', '2026-11-30T04:00:00Z']]), parts: [waiting(BELT, 1, 20)] },
        ];
        expect(partsWaiting(rows, now).map((p) => p.code)).toEqual(['BELT', 'BRG']);
    });

    it('no waiting parts → empty', () => expect(partsWaiting([{ id: 1, machine: M1, statusLogs: [], parts: [used(BRG, 1)] }], now)).toEqual([]));
});

describe('partsSheets (Excel)', () => {
    it('two sheets with Thai headers; "อื่นๆ" marked in the code column', () => {
        const sheets = partsSheets({
            used: [{ code: 'BRG', name: 'ลูกปืน', unit: 'ตัว', other: false, qty: 7, requests: 3, machines: 2, byMachine: [{ machine: M1, qty: 3, requests: 2 }] }, { code: null, name: 'โอริง', unit: 'ชิ้น', other: true, qty: 2, requests: 2, machines: 1, byMachine: [] }],
            waiting: [{ code: 'BRG', name: 'ลูกปืน', unit: 'ตัว', other: false, rounds: 3, waitMin: 210, qty: 4, requests: 2, machines: 2 }],
        });
        expect(sheets.map((s) => s.name)).toEqual(['อะไหล่ที่ใช้', 'อะไหล่ที่ทำให้ต้องรอ']);
        expect(sheets[0].columns.map((c) => c.header)).toEqual(['รหัส', 'ชื่อ', 'หน่วย', 'จำนวนใบ', 'จำนวนรวม', 'จำนวนเครื่อง', 'เครื่องที่ใช้']);
        expect(sheets[0].rows[0]).toEqual({ code: 'BRG', name: 'ลูกปืน', unit: 'ตัว', requests: 3, qty: 7, machines: 2, byMachine: 'M-01 ×3 (2 ใบ)' });
        expect(sheets[0].rows[1].code).toBe('อื่นๆ');
        expect(sheets[1].columns.map((c) => c.header)).toEqual(['รหัส', 'ชื่อ', 'หน่วย', 'ครั้งที่รอ', 'เวลารอรวม (ชม.)', 'จำนวนที่รอรวม', 'จำนวนใบ', 'จำนวนเครื่อง']);
        expect(sheets[1].rows[0]).toMatchObject({ rounds: 3, waitHr: 3.5 });
    });
});
