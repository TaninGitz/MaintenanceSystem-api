const { manMinutes, buildTeam, planPrimaryChange } = require('../repairTeam');

const T = (hhmm) => new Date(`2026-11-21T${hhmm}:00+07:00`);
const now = T('12:00');
const log = (userId, start, end = null) => ({ userId, startedAt: T(start), endedAt: end ? T(end) : null });

describe('manMinutes (spec §8 Man-hour = sum of every WorkLog, real time)', () => {
    it('sums closed and open logs per user; open log runs to now', () => {
        const r = manMinutes([log(1, '08:00', '09:30'), log(1, '10:00', '10:15'), log(2, '11:00')], now);
        expect(r.byUser).toEqual({ 1: 105, 2: 60 });
        expect(r.totalMin).toBe(165);
    });

    it('floors per user and the total is the sum of the shown values', () => {
        const a = { userId: 1, startedAt: new Date('2026-11-21T01:00:00Z'), endedAt: new Date('2026-11-21T01:00:59Z') };
        const b = { userId: 2, startedAt: new Date('2026-11-21T01:00:00Z'), endedAt: new Date('2026-11-21T01:01:59Z') };
        expect(manMinutes([a, b], now)).toEqual({ byUser: { 1: 0, 2: 1 }, totalMin: 1 });
    });

    it('a log ending before it starts (clock trouble) counts 0, never negative', () => {
        expect(manMinutes([log(1, '10:00', '09:00')], now)).toEqual({ byUser: { 1: 0 }, totalMin: 0 });
    });

    it('no logs → empty', () => {
        expect(manMinutes([], now)).toEqual({ byUser: {}, totalMin: 0 });
    });
});

describe('buildTeam', () => {
    const u = (id, name) => ({ id, name, employeeCode: `E${id}` });
    const as = (userId, role, joined, left = null) => ({ userId, role, joinedAt: T(joined), leftAt: left ? T(left) : null, user: u(userId, `U${userId}`) });

    it('primary first, then helpers by join time, then people who left; with working flag + man-minutes', () => {
        const team = buildTeam(
            [as(3, 'HELPER', '09:00'), as(1, 'PRIMARY', '08:00', '10:00'), as(2, 'PRIMARY', '10:00'), as(4, 'HELPER', '08:30')],
            [log(1, '08:00', '10:00'), log(2, '10:00'), log(3, '09:00', '09:20')],
            now
        );
        expect(team.map((m) => [m.user.id, m.role, m.active, m.working, m.manMin])).toEqual([
            [2, 'PRIMARY', true, true, 120],
            [4, 'HELPER', true, false, 0],
            [3, 'HELPER', true, false, 20],
            [1, null, false, false, 120],
        ]);
    });

    it('someone who left and came back appears once, as their current role', () => {
        const team = buildTeam([as(1, 'HELPER', '08:00', '09:00'), as(1, 'PRIMARY', '09:00')], [log(1, '08:00', '08:30')], now);
        expect(team).toHaveLength(1);
        expect(team[0]).toMatchObject({ role: 'PRIMARY', active: true, manMin: 30 });
    });

    it('a former member keeps their man-hour after a transfer', () => {
        const team = buildTeam([as(1, 'PRIMARY', '08:00', '09:00'), as(2, 'PRIMARY', '09:00')], [log(1, '08:00', '09:00')], now);
        expect(team.find((m) => m.user.id === 1)).toMatchObject({ role: null, active: false, manMin: 60 });
    });
});

describe('planPrimaryChange (spec §7 transfer / change primary)', () => {
    it('transfer: the old primary leaves and stops working', () => {
        expect(planPrimaryChange({ primaryId: 1, memberIds: [1], newId: 2, keepOld: false })).toEqual({
            ok: true,
            value: { closeUserIds: [1], create: [{ userId: 2, role: 'PRIMARY' }], stopWorkUserIds: [1] },
        });
    });

    it('keepOld: the old primary stays as a helper (time keeps running)', () => {
        expect(planPrimaryChange({ primaryId: 1, memberIds: [1], newId: 2, keepOld: true })).toEqual({
            ok: true,
            value: { closeUserIds: [1], create: [{ userId: 2, role: 'PRIMARY' }, { userId: 1, role: 'HELPER' }], stopWorkUserIds: [] },
        });
    });

    it('promoting a helper closes their helper row first', () => {
        expect(planPrimaryChange({ primaryId: 1, memberIds: [1, 2], newId: 2, keepOld: false }).value).toEqual({
            closeUserIds: [1, 2],
            create: [{ userId: 2, role: 'PRIMARY' }],
            stopWorkUserIds: [1],
        });
    });

    it('no primary yet (OPEN): just create', () => {
        expect(planPrimaryChange({ primaryId: null, memberIds: [], newId: 2, keepOld: true }).value).toEqual({
            closeUserIds: [],
            create: [{ userId: 2, role: 'PRIMARY' }],
            stopWorkUserIds: [],
        });
    });

    it('same person → error', () => {
        expect(planPrimaryChange({ primaryId: 1, memberIds: [1], newId: 1, keepOld: false })).toEqual({ ok: false, message: 'ช่างคนนี้เป็นช่างหลักอยู่แล้ว' });
    });
});
