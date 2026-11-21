const { timeSegments, repairTiming, buildTimeline } = require('../repairTimeline');

const at = (hhmm) => new Date(`2026-11-21T${hhmm}:00+07:00`);
const log = (id, fromStatus, toStatus, hhmm, actorId = 1, note = null) => ({ id, fromStatus, toStatus, at: at(hhmm), actorId, actor: { id: actorId, name: `U${actorId}` }, note });

// The mockup's MR-2609-0012: stop 09:52, report 09:58, take 10:04, start 10:06, done 10:30,
// rework 10:38, start 10:40, done 10:42.
const logs = [
    log(1, null, 'OPEN', '09:58'),
    log(2, 'OPEN', 'ASSIGNED', '10:04'),
    log(3, 'ASSIGNED', 'IN_PROGRESS', '10:06'),
    log(4, 'IN_PROGRESS', 'DONE', '10:30'),
    log(5, 'DONE', 'REWORK', '10:38', 9, 'ยังมีน้ำมันซึม'),
    log(6, 'REWORK', 'IN_PROGRESS', '10:40'),
    log(7, 'IN_PROGRESS', 'DONE', '10:42'),
];
const req = { stoppedAt: at('09:52'), reportedAt: at('09:58'), firstAssignedAt: at('10:04'), lastDoneAt: at('10:42'), reworkCount: 1, status: 'DONE', impact: 'LINE_STOP' };

describe('timeSegments (where the downtime went — real time, B9b)', () => {
    it('stop → report → waiting → repair → returned (DONE until rework) → waiting → repair', () => {
        const s = timeSegments(req, logs, at('11:00'));
        expect(s.map((x) => [x.kind, x.minutes])).toEqual([
            ['before_report', 6],
            ['waiting', 8], // 09:58 → 10:06 (OPEN + ASSIGNED merged)
            ['repair', 24],
            ['returned', 8], // 10:30 DONE → 10:38 REWORK
            ['waiting', 2], // REWORK → start again
            ['repair', 2],
        ]);
        expect(s.reduce((a, x) => a + x.minutes, 0)).toBe(50); // = 09:52 → 10:42
    });

    it('still open: runs to now; ON_HOLD becomes hold', () => {
        const open = [log(1, null, 'OPEN', '09:58'), log(2, 'OPEN', 'ASSIGNED', '10:04'), log(3, 'ASSIGNED', 'IN_PROGRESS', '10:06'), log(4, 'IN_PROGRESS', 'ON_HOLD', '10:20')];
        const s = timeSegments({ ...req, lastDoneAt: null, status: 'ON_HOLD' }, open, at('11:00'));
        expect(s.map((x) => [x.kind, x.minutes])).toEqual([
            ['before_report', 6],
            ['waiting', 8],
            ['repair', 14],
            ['hold', 40],
        ]);
    });

    it('no back-dated stop → no before_report; cancelled stops at the cancel', () => {
        const c = [log(1, null, 'OPEN', '09:58'), log(2, 'OPEN', 'CANCELLED', '10:10')];
        expect(timeSegments({ ...req, stoppedAt: at('09:58'), lastDoneAt: null, status: 'CANCELLED' }, c, at('11:00')).map((x) => [x.kind, x.minutes])).toEqual([['waiting', 12]]);
    });

    it('CLOSED after the last DONE: the segments end at lastDoneAt (downtime end)', () => {
        const closed = [...logs, log(8, 'DONE', 'CLOSED', '10:50')];
        expect(timeSegments({ ...req, status: 'CLOSED' }, closed, at('11:00')).reduce((a, x) => a + x.minutes, 0)).toBe(50);
    });
});

describe('repairTiming (KPI row)', () => {
    it('response = report → first taken; rounds = DONE count; hold total', () => {
        const holdLogs = [...logs.slice(0, 3), log(10, 'IN_PROGRESS', 'ON_HOLD', '10:10'), log(11, 'ON_HOLD', 'IN_PROGRESS', '10:25'), ...logs.slice(3)];
        expect(repairTiming(req, holdLogs, at('11:00'))).toEqual({ responseMin: 6, rounds: 2, holdMin: 15 });
    });
    it('not taken yet → response null; never done → 0 rounds', () => {
        expect(repairTiming({ ...req, firstAssignedAt: null, lastDoneAt: null, status: 'OPEN' }, [logs[0]], at('11:00'))).toEqual({ responseMin: null, rounds: 0, holdMin: 0 });
    });
});

describe('buildTimeline (status history + team events, B9b)', () => {
    const u = (id) => ({ id, name: `U${id}` });
    const as = (userId, role, joined, left = null, by = userId) => ({ userId, role, joinedAt: at(joined), leftAt: left ? at(left) : null, user: u(userId), assignedBy: u(by), assignedById: by });

    it('starts with the stop, marks the downtime end, adds helper join (by someone / self)', () => {
        const t = buildTimeline(req, logs, [as(1, 'PRIMARY', '10:04'), as(2, 'HELPER', '10:15', null, 1), as(3, 'HELPER', '10:20')]);
        expect(t[0]).toMatchObject({ kind: 'stopped', at: at('09:52'), backdatedMin: 6 });
        expect(t.filter((e) => e.kind === 'helper').map((e) => [e.user.id, e.by?.id ?? null])).toEqual([
            [2, 1],
            [3, null], // joined by themselves
        ]);
        expect(t.filter((e) => e.downtimeEnd).map((e) => e.id)).toEqual([7]); // the last DONE only
        expect(t.map((e) => e.at.getTime())).toEqual([...t.map((e) => e.at.getTime())].sort((a, b) => a - b));
    });

    it('the first primary is the status change (no extra event); later primaries are changes', () => {
        const t = buildTimeline(req, logs, [as(1, 'PRIMARY', '10:04', '10:20'), as(4, 'PRIMARY', '10:20', null, 9)]);
        expect(t.filter((e) => e.kind === 'primary').map((e) => [e.user.id, e.from?.id, e.by.id])).toEqual([[4, 1, 9]]);
        expect(t.some((e) => e.kind === 'left')).toBe(false); // the old primary's exit is the change itself
    });

    it('old primary kept as helper = one change event, no join/leave noise', () => {
        const t = buildTimeline(req, logs, [as(1, 'PRIMARY', '10:04', '10:20'), as(4, 'PRIMARY', '10:20', null, 9), as(1, 'HELPER', '10:20', null, 9)]);
        expect(t.filter((e) => ['helper', 'left', 'primary'].includes(e.kind)).map((e) => e.kind)).toEqual(['primary']);
        expect(t.find((e) => e.kind === 'primary').keptAsHelper).toBe(true);
    });

    it('a helper leaving shows; everyone closed by a cancel does not', () => {
        const t = buildTimeline(req, logs, [as(1, 'PRIMARY', '10:04'), as(2, 'HELPER', '10:10', '10:25')]);
        expect(t.filter((e) => e.kind === 'left').map((e) => e.user.id)).toEqual([2]);
        const cancelLogs = [logs[0], logs[1], log(9, 'ASSIGNED', 'CANCELLED', '10:12')];
        const tc = buildTimeline({ ...req, lastDoneAt: null, status: 'CANCELLED' }, cancelLogs, [as(1, 'PRIMARY', '10:04', '10:12')]);
        expect(tc.some((e) => e.kind === 'left')).toBe(false);
    });

    it('leaving and becoming primary a moment later are two events (row times compare exactly)', () => {
        const sec = (s) => new Date(at('10:20').getTime() + s * 1000);
        const rows = [
            as(1, 'PRIMARY', '10:04'),
            { ...as(2, 'HELPER', '10:10'), leftAt: sec(0) }, // leaves 10:20:00
            { ...as(2, 'PRIMARY', '10:20', null, 9), joinedAt: sec(1.8) }, // primary 1.8 s later
        ];
        rows[0].leftAt = sec(1.8);
        const t = buildTimeline(req, logs, rows);
        expect(t.filter((e) => e.kind === 'left').map((e) => e.user.id)).toEqual([2]);
        expect(t.filter((e) => e.kind === 'primary').map((e) => e.user.id)).toEqual([2]);
    });

    it('stop at the report time → not back-dated', () => {
        expect(buildTimeline({ ...req, stoppedAt: at('09:58') }, logs, [])[0].backdatedMin).toBe(0);
    });
});
