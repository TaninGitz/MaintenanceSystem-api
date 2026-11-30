const { dayStatus, netDowntime, validateLineException, exceptionEffectError, canEditLineDay } = require('../workCalendar');

const bkk = (s) => new Date(s.replace(' ', 'T') + ':00+07:00');
// 2026-11-22 = Sunday (weekly off), 2026-11-23 = Monday, 2026-12-05 = company holiday (Sat)
const SUN = [{ year: 2026, lineId: null, weekdays: '0' }];
const cal = (exceptions, lineId = 1) => ({ weekly: SUN, holidays: { '2026-12-05': 'วันพ่อ' }, exceptions, lineId });

describe('dayStatus — line exception sits above company holiday and weekly off', () => {
    it('OFF on a working day → off, with the normal status as base', () => {
        expect(dayStatus('2026-11-23', cal({ '2026-11-23': { kind: 'OFF', reason: 'ซ่อมใหญ่' } }))).toEqual({
            off: true,
            partial: false,
            offRanges: [[0, 1440]],
            reason: 'line_off',
            name: 'ซ่อมใหญ่',
            base: { off: false, partial: false, offRanges: [], reason: null, name: null },
        });
    });
    it('WORK on a weekly off → working', () => {
        expect(dayStatus('2026-11-22', cal({ '2026-11-22': { kind: 'WORK', reason: 'OT' } }))).toEqual({
            off: false,
            partial: false,
            offRanges: [],
            reason: 'line_work',
            name: 'OT',
            base: { off: true, partial: false, offRanges: [[0, 1440]], reason: 'weekly', name: null },
        });
    });
    it('WORK beats a company holiday', () => {
        const st = dayStatus('2026-12-05', cal({ '2026-12-05': { kind: 'WORK', reason: 'เร่งงาน' } }));
        expect(st.off).toBe(false);
        expect(st.base).toEqual({ off: true, partial: false, offRanges: [[0, 1440]], reason: 'holiday', name: 'วันพ่อ' });
    });
    it('no exception → unchanged shape (no base); missing exceptions map is fine', () => {
        expect(dayStatus('2026-11-23', cal({}))).toEqual({ off: false, partial: false, offRanges: [], reason: null, name: null });
        expect(dayStatus('2026-11-22', { weekly: SUN, holidays: {}, lineId: 1 })).toEqual({ off: true, partial: false, offRanges: [[0, 1440]], reason: 'weekly', name: null });
    });
});

describe('netDowntime with line exceptions', () => {
    it('OT on Sunday is not deducted; line-only off Monday is', () => {
        const c = cal({ '2026-11-22': { kind: 'WORK', reason: 'OT' }, '2026-11-23': { kind: 'OFF', reason: 'ไม่มีแผน' } });
        const r = netDowntime(bkk('2026-11-21 12:00'), bkk('2026-11-24 12:00'), c);
        expect(r.grossMin).toBe(72 * 60);
        expect(r.netMin).toBe(48 * 60);
        expect(r.deducted).toEqual([{ date: '2026-11-23', minutes: 1440, reason: 'line_off', name: 'ไม่มีแผน' }]);
    });
});

describe('validateLineException', () => {
    const ok = { lineId: 3, date: '2026-11-23', kind: 'OFF', reason: '  ซ่อมใหญ่ ' };
    it('accepts and trims', () => {
        expect(validateLineException(ok)).toEqual({ ok: true, value: { lineId: 3, date: '2026-11-23', kind: 'OFF', reason: 'ซ่อมใหญ่', startMin: null, endMin: null } });
        expect(validateLineException({ ...ok, lineId: '3', kind: 'WORK' }).value).toMatchObject({ lineId: 3, kind: 'WORK' });
    });
    it.each([
        [{ ...ok, lineId: 0 }, 'ไลน์ไม่ถูกต้อง'],
        [{ ...ok, lineId: 'x' }, 'ไลน์ไม่ถูกต้อง'],
        [{ ...ok, date: '2026-02-30' }, 'วันที่ไม่ถูกต้อง'],
        [{ ...ok, date: undefined }, 'วันที่ไม่ถูกต้อง'],
        [{ ...ok, kind: 'off' }, 'ประเภทไม่ถูกต้อง'],
        [{ ...ok, reason: '   ' }, 'กรุณากรอกเหตุผล'],
        [{ ...ok, reason: 'ก'.repeat(201) }, 'เหตุผลต้องไม่เกิน 200 ตัวอักษร'],
    ])('rejects %o', (body, message) => {
        expect(validateLineException(body)).toEqual({ ok: false, message });
    });
    it('reason exactly 200 chars is fine', () => {
        expect(validateLineException({ ...ok, reason: 'ก'.repeat(200) }).ok).toBe(true);
    });
});

describe('exceptionEffectError (reject an exception that changes nothing)', () => {
    const work = { off: false, partial: false, offRanges: [], reason: null, name: null };
    const weekly = { off: true, partial: false, offRanges: [[0, 1440]], reason: 'weekly', name: null };
    it('OFF on a working day / WORK on an off day → null (ok)', () => {
        expect(exceptionEffectError('OFF', work)).toBeNull();
        expect(exceptionEffectError('WORK', weekly)).toBeNull();
    });
    it('OFF on an off day / WORK on a working day → message', () => {
        expect(exceptionEffectError('OFF', weekly)).toBe('วันนี้เป็นวันหยุดของไลน์อยู่แล้ว');
        expect(exceptionEffectError('WORK', work)).toBe('วันนี้เป็นวันทำงานของไลน์อยู่แล้ว');
    });
});

describe('canEditLineDay (SUP = any line, today onward; ADMIN = past too)', () => {
    const sup = { departmentId: 2, permissions: ['calendar.line'] };
    const admin = { departmentId: null, permissions: ['calendar.line', 'calendar.company'] };
    const today = '2026-11-20';
    it('SUP: today and future, any line (maintenance supervisor — spec §3)', () => {
        expect(canEditLineDay(sup, '2026-11-20', today)).toBe(true);
        expect(canEditLineDay(sup, '2027-01-01', today)).toBe(true);
    });
    it('SUP: not past days', () => {
        expect(canEditLineDay(sup, '2026-11-19', today)).toBe(false);
    });
    it('ADMIN: past included', () => {
        expect(canEditLineDay(admin, '2020-01-01', today)).toBe(true);
    });
    it('no calendar.line → never', () => {
        expect(canEditLineDay({ permissions: ['calendar.company'] }, '2026-11-21', today)).toBe(false);
        expect(canEditLineDay({ departmentId: 1 }, '2026-11-21', today)).toBe(false);
        expect(canEditLineDay(undefined, '2026-11-21', today)).toBe(false);
    });
});
