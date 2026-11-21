const { boardColumns, boardSummary, techLoad } = require('../repairBoard');

const at = (hhmm) => new Date(`2026-11-21T${hhmm}:00+07:00`);
const now = at('10:00');
const r = (id, status, impact = 'ABNORMAL', priority = 'NORMAL', reported = '09:00', stopped = reported) => ({ id, status, impact, priority, reportedAt: at(reported), stoppedAt: at(stopped) });

describe('boardColumns (spec §10 #6 — columns by status, queue order inside)', () => {
    it('OPEN / ASSIGNED+IN_PROGRESS+REWORK / ON_HOLD / DONE; closed ones are not on the board', () => {
        const c = boardColumns([r(1, 'OPEN'), r(2, 'ASSIGNED'), r(3, 'IN_PROGRESS'), r(4, 'REWORK'), r(5, 'ON_HOLD'), r(6, 'DONE'), r(7, 'CLOSED'), r(8, 'CANCELLED')]);
        expect(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.map((x) => x.id)]))).toEqual({ open: [1], working: [2, 3, 4], hold: [5], done: [6] });
    });

    it('each column uses the queue order (Line stop → priority → time)', () => {
        const c = boardColumns([r(1, 'OPEN', 'ABNORMAL', 'NORMAL', '08:00'), r(2, 'OPEN', 'LINE_STOP', 'URGENT', '09:30'), r(3, 'OPEN', 'QUALITY', 'HIGH', '09:00')]);
        expect(c.open.map((x) => x.id)).toEqual([2, 3, 1]);
    });
});

describe('boardSummary (the 4 tiles on top)', () => {
    it('counts + longest stop + OPEN waiting longer than X minutes', () => {
        const s = boardSummary(
            [
                r(1, 'OPEN', 'LINE_STOP', 'URGENT', '09:55', '09:40'), // waiting 5 min, stopped since 09:40
                r(2, 'OPEN', 'ABNORMAL', 'NORMAL', '09:30'), // waiting 30 min → overdue
                r(3, 'IN_PROGRESS', 'LINE_STOP', 'URGENT', '08:00', '07:50'), // longest stop
                r(4, 'ON_HOLD', 'ABNORMAL'),
                r(5, 'DONE', 'LINE_STOP'), // repaired — not stopped any more
                r(6, 'REWORK'),
            ],
            now,
            10
        );
        expect(s).toEqual({
            stopped: { count: 2, longestSince: at('07:50') },
            open: { count: 2, overdue: 1 },
            working: { repair: 2, hold: 1 },
            done: { count: 1 },
        });
    });

    it('exactly X minutes is not overdue yet; empty board', () => {
        expect(boardSummary([r(1, 'OPEN', 'ABNORMAL', 'NORMAL', '09:50')], now, 10).open.overdue).toBe(0);
        expect(boardSummary([], now, 10)).toEqual({ stopped: { count: 0, longestSince: null }, open: { count: 0, overdue: 0 }, working: { repair: 0, hold: 0 }, done: { count: 0 } });
    });
});

describe('techLoad (ภาระงานของช่าง)', () => {
    const techs = [
        { id: 1, name: 'สมชาย', role: 'TECHNICIAN' },
        { id: 2, name: 'วีระ', role: 'TECHNICIAN' },
        { id: 3, name: 'อนันต์', role: 'LEADER' },
        { id: 4, name: 'กิตติ', role: 'TECHNICIAN' },
    ];
    const members = [
        { userId: 1, requestId: 10, role: 'PRIMARY' },
        { userId: 1, requestId: 11, role: 'PRIMARY' },
        { userId: 2, requestId: 10, role: 'HELPER' },
        { userId: 3, requestId: 12, role: 'PRIMARY' },
    ];
    const logs = [{ userId: 2, requestId: 10, code: 'MR-1' }];

    it('jobs held (primary / helper) and what each is working on now', () => {
        const load = techLoad(techs, members, logs);
        expect(load.find((t) => t.user.id === 1)).toMatchObject({ holding: 2, primaryCount: 2, helperCount: 0, working: null });
        expect(load.find((t) => t.user.id === 2)).toMatchObject({ holding: 1, helperCount: 1, working: { requestId: 10, code: 'MR-1' } });
        expect(load.find((t) => t.user.id === 4)).toMatchObject({ holding: 0, working: null });
    });

    it('order: working now → most jobs → name; everyone listed (free technicians too)', () => {
        expect(techLoad(techs, members, logs).map((t) => t.user.id)).toEqual([2, 1, 3, 4]);
    });
});
