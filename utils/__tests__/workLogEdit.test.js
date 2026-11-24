const { autoCutDue, autoCutAt, validateEndEdit, canEditWorkLogs } = require('../workLogEdit');

const T = (hhmm, day = '24') => new Date(`2026-11-${day}T${hhmm}:00+07:00`);
const log = (start, end = null) => ({ id: 1, startedAt: T(start), endedAt: end ? T(end) : null });
const H = 8;

describe('autoCutDue / autoCutAt (B7c: forgotten "stop" — cut at startedAt + X hours)', () => {
    it('open log exactly X hours old is due; cut point = startedAt + X', () => {
        const l = log('08:00');
        expect(autoCutDue(l, T('16:00'), H)).toBe(true);
        expect(autoCutAt(l, H)).toEqual(T('16:00'));
    });

    it('open log younger than X is not due', () => {
        expect(autoCutDue(log('08:00'), T('15:59'), H)).toBe(false);
    });

    it('closed log is never due, however long', () => {
        expect(autoCutDue(log('08:00', '23:00'), T('12:00', '25'), H)).toBe(false);
    });

    it('a late job run still cuts at startedAt + X, not at now', () => {
        const l = log('08:00');
        expect(autoCutDue(l, T('09:00', '26'), H)).toBe(true);
        expect(autoCutAt(l, H)).toEqual(T('16:00'));
    });
});

describe('validateEndEdit (B7c: shorten endedAt only, reason required)', () => {
    const now = T('18:00');
    const ok = (l, endedAt, note = 'ลืมกดหยุด') => validateEndEdit(l, { endedAt, note }, now);

    it('closed log: shorter end is accepted, reason trimmed', () => {
        const r = validateEndEdit(log('08:00', '16:00'), { endedAt: T('12:00').toISOString(), note: '  ลืมกดหยุด  ' }, now);
        expect(r).toEqual({ ok: true, value: { endedAt: T('12:00'), note: 'ลืมกดหยุด' } });
    });

    it('closed log: same or later end is rejected (shorten only)', () => {
        expect(ok(log('08:00', '16:00'), T('16:00').toISOString()).ok).toBe(false);
        expect(ok(log('08:00', '16:00'), T('17:00').toISOString()).ok).toBe(false);
    });

    it('end must be after start', () => {
        expect(ok(log('08:00', '16:00'), T('08:00').toISOString()).ok).toBe(false);
        expect(ok(log('08:00', '16:00'), T('07:00').toISOString()).ok).toBe(false);
    });

    it('open log: any end between start and now closes it (leader stops on the tech\'s behalf)', () => {
        expect(ok(log('08:00'), T('17:30').toISOString())).toEqual({ ok: true, value: { endedAt: T('17:30'), note: 'ลืมกดหยุด' } });
    });

    it('open log: end in the future is rejected; within clock skew it becomes now', () => {
        expect(ok(log('08:00'), T('18:10').toISOString()).ok).toBe(false);
        const r = ok(log('08:00'), new Date(now.getTime() + 60000).toISOString());
        expect(r).toEqual({ ok: true, value: { endedAt: now, note: 'ลืมกดหยุด' } });
    });

    it('reason is required and capped', () => {
        expect(ok(log('08:00', '16:00'), T('12:00').toISOString(), '   ').ok).toBe(false);
        expect(validateEndEdit(log('08:00', '16:00'), { endedAt: T('12:00').toISOString() }, now).ok).toBe(false);
        expect(ok(log('08:00', '16:00'), T('12:00').toISOString(), 'x'.repeat(201)).ok).toBe(false);
        expect(ok(log('08:00', '16:00'), T('12:00').toISOString(), 'x'.repeat(200)).ok).toBe(true);
    });

    it('missing / invalid time is rejected with a message', () => {
        for (const v of [undefined, null, '', 'abc']) {
            const r = ok(log('08:00', '16:00'), v);
            expect(r.ok).toBe(false);
            expect(typeof r.message).toBe('string');
        }
    });
});

describe('canEditWorkLogs', () => {
    it('repair.assign (Leader / Sup / Admin) only', () => {
        expect(canEditWorkLogs({ permissions: ['repair.assign'] })).toBe(true);
        expect(canEditWorkLogs({ permissions: ['repair.work'] })).toBe(false);
        expect(canEditWorkLogs({ permissions: [] })).toBe(false);
    });
});
