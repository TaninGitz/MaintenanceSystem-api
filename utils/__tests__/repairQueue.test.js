const { sortQueue, QUEUE_MINE_STATUSES } = require('../repairQueue');

const at = (hhmm) => new Date(`2026-11-21T${hhmm}:00+07:00`);
const r = (id, impact, priority, hhmm) => ({ id, impact, priority, reportedAt: at(hhmm) });

describe('sortQueue (spec §7: Line stop on top → Priority → time reported)', () => {
    it('Line stop always first, even when its priority was lowered', () => {
        const out = sortQueue([r(1, 'ABNORMAL', 'URGENT', '08:00'), r(2, 'LINE_STOP', 'NORMAL', '09:00')]);
        expect(out.map((x) => x.id)).toEqual([2, 1]);
    });

    it('then priority URGENT > HIGH > NORMAL', () => {
        const out = sortQueue([r(1, 'ABNORMAL', 'NORMAL', '07:00'), r(2, 'QUALITY', 'HIGH', '09:00'), r(3, 'ABNORMAL', 'URGENT', '10:00')]);
        expect(out.map((x) => x.id)).toEqual([3, 2, 1]);
    });

    it('then the oldest report first; ties by id', () => {
        const out = sortQueue([r(3, 'LINE_STOP', 'URGENT', '09:00'), r(1, 'LINE_STOP', 'URGENT', '08:00'), r(2, 'LINE_STOP', 'URGENT', '09:00')]);
        expect(out.map((x) => x.id)).toEqual([1, 2, 3]);
    });

    it('accepts ISO strings and does not mutate the input', () => {
        const input = [{ id: 1, impact: 'ABNORMAL', priority: 'NORMAL', reportedAt: '2026-11-21T02:00:00Z' }, { id: 2, impact: 'ABNORMAL', priority: 'NORMAL', reportedAt: '2026-11-21T01:00:00Z' }];
        expect(sortQueue(input).map((x) => x.id)).toEqual([2, 1]);
        expect(input.map((x) => x.id)).toEqual([1, 2]);
    });

    it('unknown priority sorts after NORMAL', () => {
        expect(sortQueue([r(1, 'ABNORMAL', 'X', '07:00'), r(2, 'ABNORMAL', 'NORMAL', '09:00')]).map((x) => x.id)).toEqual([2, 1]);
    });
});

describe('QUEUE_MINE_STATUSES', () => {
    it('"งานของฉัน" = jobs still needing the technician (not DONE / closed)', () => {
        expect(QUEUE_MINE_STATUSES).toEqual(['ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'REWORK']);
    });
});
