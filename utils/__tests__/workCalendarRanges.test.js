// B15 — off ranges within a day (half-day holidays, weekly "off from HH:mm", line OFF / WORK ranges).
// B17 — a calendar day runs 07:00 → 07:00 next day; ranges are minutes since 07:00 (0 … 1440),
// typed / shown as clock times in that order (12:00 = 300, 24:00 = 1020, 07:00 as an end = 1440).
// The whole-day behaviour stays covered by workCalendar.test.js.
const W = require('../workCalendar');
const { parseHHmm, minToHHmm, clockToOp, opToHHmm, dayStatus, normalDayStatus, netDowntime, isOffAt, exceptionEffectError, validateHoliday, validateWeekly, validateLineException, parseHolidayRows, parseTimeCell } = W;

const at = (s) => new Date(s); // ISO with +07:00
const DAY = 1440;
const NOON = 300; // 12:00
const MIDNIGHT = 1020; // 00:00 / 24:00
// 2026-12-05 is a Saturday, 2026-12-07 a Monday
const weekly = (partial = null, weekdays = '0') => [{ year: 2026, lineId: null, weekdays, partial }];
const cal = (over = {}) => ({ lineId: 1, weekly: weekly(), holidays: {}, exceptions: {}, ...over });

describe('parseHHmm / minToHHmm (clock minutes)', () => {
    it('HH:mm → minutes of the clock day; 24:00 allowed', () => {
        expect(parseHHmm('00:00')).toBe(0);
        expect(parseHHmm('12:30')).toBe(750);
        expect(parseHHmm(' 8:05 ')).toBe(485);
        expect(parseHHmm('24:00')).toBe(1440);
    });
    it('rejects garbage / out of range', () => {
        for (const v of ['24:01', '25:00', '12:60', '1230', '', null, undefined, 'x', '12:5', 720]) expect(parseHHmm(v)).toBeNull();
    });
    it('minToHHmm', () => {
        expect(minToHHmm(0)).toBe('00:00');
        expect(minToHHmm(750)).toBe('12:30');
        expect(minToHHmm(1440)).toBe('24:00');
    });
});

describe('B17 clockToOp / opToHHmm (clock ↔ minutes since 07:00)', () => {
    it('starts', () => {
        expect(clockToOp(420, false)).toBe(0); // 07:00
        expect(clockToOp(720, false)).toBe(NOON);
        expect(clockToOp(0, false)).toBe(MIDNIGHT);
        expect(clockToOp(419, false)).toBe(1439); // 06:59
    });
    it('ends: 07:00 = end of the day, 24:00 = 00:00 = midnight', () => {
        expect(clockToOp(420, true)).toBe(DAY);
        expect(clockToOp(1440, true)).toBe(MIDNIGHT);
        expect(clockToOp(0, true)).toBe(MIDNIGHT);
        expect(clockToOp(1020, true)).toBe(600); // 17:00
    });
    it('back to text (an end at midnight reads 24:00)', () => {
        expect(opToHHmm(0)).toBe('07:00');
        expect(opToHHmm(NOON)).toBe('12:00');
        expect(opToHHmm(MIDNIGHT)).toBe('00:00');
        expect(opToHHmm(MIDNIGHT, true)).toBe('24:00');
        expect(opToHHmm(DAY, true)).toBe('07:00');
    });
});

describe('normalDayStatus with ranges', () => {
    it('no range anywhere = same answers as before (string holiday = whole day)', () => {
        expect(normalDayStatus('2026-12-07', cal())).toMatchObject({ off: false, partial: false, offRanges: [] });
        expect(normalDayStatus('2026-12-06', cal())).toMatchObject({ off: true, partial: false, offRanges: [[0, DAY]], reason: 'weekly' });
        expect(normalDayStatus('2026-12-07', cal({ holidays: { '2026-12-07': 'วันหยุด' } }))).toMatchObject({ off: true, offRanges: [[0, DAY]], reason: 'holiday', name: 'วันหยุด' });
    });

    it('half-day company holiday (12:00–07:00) on a working day', () => {
        const st = normalDayStatus('2026-12-07', cal({ holidays: { '2026-12-07': { name: 'ครึ่งวัน', range: [NOON, DAY] } } }));
        expect(st).toEqual({ off: false, partial: true, offRanges: [[NOON, DAY]], reason: 'holiday', name: 'ครึ่งวัน' });
    });

    it('weekly partial: Saturday off from 12:00 every week', () => {
        const c = cal({ weekly: weekly(JSON.stringify({ 6: [NOON, DAY] })) });
        expect(normalDayStatus('2026-12-05', c)).toMatchObject({ off: false, partial: true, offRanges: [[NOON, DAY]], reason: 'weekly' });
        expect(normalDayStatus('2026-12-06', c)).toMatchObject({ off: true, reason: 'weekly' }); // Sunday still whole
        expect(normalDayStatus('2026-12-07', c)).toMatchObject({ off: false, partial: false });
    });

    it('a per-line weekly row replaces the default set including its partials', () => {
        const c = cal({ weekly: [...weekly(JSON.stringify({ 6: [NOON, DAY] })), { year: 2026, lineId: 1, weekdays: '0', partial: null }] });
        expect(normalDayStatus('2026-12-05', c).partial).toBe(false);
    });

    it('holiday range ∪ weekly range; overlapping or touching ranges merge', () => {
        const c = cal({ weekly: weekly(JSON.stringify({ 6: [NOON, DAY] })), holidays: { '2026-12-05': { name: 'x', range: [60, 360] } } });
        expect(normalDayStatus('2026-12-05', c).offRanges).toEqual([[60, DAY]]);
    });

    it('ranges covering the whole day = off (not partial)', () => {
        const c = cal({ weekly: weekly(JSON.stringify({ 6: [NOON, DAY] })), holidays: { '2026-12-05': { name: 'x', range: [0, NOON] } } });
        expect(normalDayStatus('2026-12-05', c)).toMatchObject({ off: true, partial: false, offRanges: [[0, DAY]] });
    });
});

describe('dayStatus — line exceptions with ranges', () => {
    it('OFF range on a working day = that range off', () => {
        const st = dayStatus('2026-12-07', cal({ exceptions: { '2026-12-07': { kind: 'OFF', reason: 'ไฟดับ', range: [360, 600] } } }));
        expect(st).toMatchObject({ off: false, partial: true, offRanges: [[360, 600]], reason: 'line_off', name: 'ไฟดับ' });
        expect(st.base).toMatchObject({ off: false, offRanges: [] });
    });

    it('OFF range adds to a half-day holiday', () => {
        const st = dayStatus('2026-12-07', cal({ holidays: { '2026-12-07': { name: 'h', range: [NOON, DAY] } }, exceptions: { '2026-12-07': { kind: 'OFF', reason: 'r', range: [60, 180] } } }));
        expect(st.offRanges).toEqual([[60, 180], [NOON, DAY]]);
    });

    it('WORK range = OT for part of an off day', () => {
        const st = dayStatus('2026-12-06', cal({ exceptions: { '2026-12-06': { kind: 'WORK', reason: 'OT เช้า', range: [60, NOON] } } }));
        expect(st).toMatchObject({ off: false, partial: true, offRanges: [[0, 60], [NOON, DAY]], reason: 'line_work' });
    });

    it('whole-day OFF / WORK behave as before', () => {
        expect(dayStatus('2026-12-07', cal({ exceptions: { '2026-12-07': { kind: 'OFF', reason: 'r' } } }))).toMatchObject({ off: true, offRanges: [[0, DAY]] });
        expect(dayStatus('2026-12-06', cal({ exceptions: { '2026-12-06': { kind: 'WORK', reason: 'r' } } }))).toMatchObject({ off: false, partial: false, offRanges: [] });
    });

    it('WORK whole day on a half-day holiday clears it', () => {
        const st = dayStatus('2026-12-07', cal({ holidays: { '2026-12-07': { name: 'h', range: [NOON, DAY] } }, exceptions: { '2026-12-07': { kind: 'WORK', reason: 'r' } } }));
        expect(st.offRanges).toEqual([]);
    });
});

describe('netDowntime with ranges', () => {
    it('half-day holiday (12:00–07:00): only the afternoon is deducted', () => {
        const c = cal({ holidays: { '2026-12-07': { name: 'ครึ่งวัน', range: [NOON, DAY] } } });
        const r = netDowntime(at('2026-12-07T10:00:00+07:00'), at('2026-12-07T15:00:00+07:00'), c);
        expect(r).toMatchObject({ grossMin: 300, netMin: 120 });
        expect(r.deducted).toEqual([{ date: '2026-12-07', minutes: 180, reason: 'holiday', name: 'ครึ่งวัน', ranges: [[NOON, DAY]] }]);
    });

    it('stop inside the off range (13:00–17:00), done after it → only the overlap', () => {
        const c = cal({ exceptions: { '2026-12-07': { kind: 'OFF', reason: 'ไฟดับ', range: [360, 600] } } });
        expect(netDowntime(at('2026-12-07T14:00:00+07:00'), at('2026-12-07T18:00:00+07:00'), c).netMin).toBe(240 - 180);
    });

    it('a night range (20:00–02:00) crosses midnight inside one day', () => {
        const c = cal({ exceptions: { '2026-12-07': { kind: 'OFF', reason: 'กะดึกหยุด', range: [780, 1140] } } });
        const r = netDowntime(at('2026-12-07T19:00:00+07:00'), at('2026-12-08T03:00:00+07:00'), c);
        expect(r).toMatchObject({ grossMin: 480, netMin: 120, deducted: [{ date: '2026-12-07', minutes: 360, reason: 'line_off' }] });
    });

    it('Saturday off from 12:00 and Sunday off: Fri 22:00 → Mon 02:00', () => {
        const c = cal({ weekly: weekly(JSON.stringify({ 6: [NOON, DAY] })) });
        // 52 h; Sat 12:00 → Sun 07:00 (19 h) + Sun 07:00 → Mon 02:00 (19 h) deducted
        const r = netDowntime(at('2026-12-04T22:00:00+07:00'), at('2026-12-07T02:00:00+07:00'), c);
        expect(r.grossMin).toBe(52 * 60);
        expect(r.netMin).toBe(52 * 60 - 38 * 60);
        expect(r.deducted.map((d) => [d.date, d.minutes])).toEqual([['2026-12-05', 1140], ['2026-12-06', 1140]]);
        expect(r.deducted[1].ranges).toBeUndefined(); // whole day: no ranges listed
    });

    it('WORK range on a Sunday (OT 08:00–17:00): only the non-OT part is deducted', () => {
        const c = cal({ exceptions: { '2026-12-06': { kind: 'WORK', reason: 'OT', range: [60, 600] } } });
        // Sun 06:00–07:00 is still Saturday (working); 07–08 and 17–20 are off
        const r = netDowntime(at('2026-12-06T06:00:00+07:00'), at('2026-12-06T20:00:00+07:00'), c);
        expect(r.netMin).toBe(840 - (60 + 180));
        expect(r.deducted[0].ranges).toEqual([[0, 60], [600, DAY]]);
    });

    it('two disjoint ranges in one day (exception OFF + half-day holiday)', () => {
        const c = cal({ holidays: { '2026-12-07': { name: 'h', range: [540, DAY] } }, exceptions: { '2026-12-07': { kind: 'OFF', reason: 'r', range: [180, 240] } } });
        expect(netDowntime(at('2026-12-07T09:00:00+07:00'), at('2026-12-07T17:00:00+07:00'), c).netMin).toBe(480 - 60 - 60);
    });

    it('a stop exactly at the boundaries deducts nothing extra (half-open ranges)', () => {
        const c = cal({ holidays: { '2026-12-07': { name: 'h', range: [NOON, DAY] } } });
        expect(netDowntime(at('2026-12-07T08:00:00+07:00'), at('2026-12-07T12:00:00+07:00'), c).netMin).toBe(240);
        expect(netDowntime(at('2026-12-07T12:00:00+07:00'), at('2026-12-07T12:00:00+07:00'), c)).toMatchObject({ grossMin: 0, netMin: 0, deducted: [] });
    });
});

describe('isOffAt (escalation: is the line off right now?)', () => {
    const c = cal({ holidays: { '2026-12-07': { name: 'h', range: [NOON, DAY] } } });
    it('inside / outside the off range; nights belong to the day before', () => {
        expect(isOffAt(at('2026-12-07T11:59:00+07:00'), c)).toBe(false);
        expect(isOffAt(at('2026-12-07T12:00:00+07:00'), c)).toBe(true);
        expect(isOffAt(at('2026-12-08T06:59:00+07:00'), c)).toBe(true); // Monday's off range runs to Tue 07:00
        expect(isOffAt(at('2026-12-08T07:00:00+07:00'), c)).toBe(false);
        expect(isOffAt(at('2026-12-06T06:00:00+07:00'), c)).toBe(false); // Sun 06:00 = Saturday night (working)
        expect(isOffAt(at('2026-12-06T09:00:00+07:00'), c)).toBe(true);
        expect(isOffAt(at('2026-12-07T06:00:00+07:00'), c)).toBe(true); // Mon 06:00 = Sunday (off)
    });
});

describe('exceptionEffectError with ranges (must change the day)', () => {
    const base = (offRanges) => ({ off: offRanges.length === 1 && offRanges[0][0] === 0 && offRanges[0][1] === DAY, offRanges });
    it('OFF: whole day refused only when the day is already fully off; a range refused when already off', () => {
        expect(exceptionEffectError('OFF', base([[0, DAY]]), null)).toBe('วันนี้เป็นวันหยุดของไลน์อยู่แล้ว');
        expect(exceptionEffectError('OFF', base([[NOON, DAY]]), null)).toBeNull();
        expect(exceptionEffectError('OFF', base([[NOON, DAY]]), [360, 480])).toBe('ช่วงเวลานี้เป็นเวลาหยุดของไลน์อยู่แล้ว');
        expect(exceptionEffectError('OFF', base([[NOON, DAY]]), [180, 360])).toBeNull();
    });
    it('WORK: needs some off time in the day / in the range', () => {
        expect(exceptionEffectError('WORK', base([]), null)).toBe('วันนี้เป็นวันทำงานของไลน์อยู่แล้ว');
        expect(exceptionEffectError('WORK', base([[NOON, DAY]]), null)).toBeNull();
        expect(exceptionEffectError('WORK', base([[NOON, DAY]]), [60, NOON])).toBe('ช่วงเวลานี้เป็นเวลาทำงานของไลน์อยู่แล้ว');
        expect(exceptionEffectError('WORK', base([[NOON, DAY]]), [60, 360])).toBeNull();
    });
    it('2-argument calls keep the old whole-day meaning', () => {
        expect(exceptionEffectError('OFF', { off: true })).toBe('วันนี้เป็นวันหยุดของไลน์อยู่แล้ว');
        expect(exceptionEffectError('WORK', { off: false })).toBe('วันนี้เป็นวันทำงานของไลน์อยู่แล้ว');
    });
});

describe('validation with times (clock in, minutes since 07:00 stored)', () => {
    const ORDER = 'เวลาสิ้นสุดต้องหลังเวลาเริ่ม (วันทำงาน 07:00 → 07:00 วันถัดไป)';
    it('holiday: optional startTime / endTime (both or neither); 07:00–07:00 = whole day', () => {
        expect(validateHoliday({ date: '2026-12-07', name: 'h' }).value).toEqual({ date: '2026-12-07', name: 'h', startMin: null, endMin: null });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '12:00', endTime: '07:00' }).value).toMatchObject({ startMin: NOON, endMin: DAY });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '12:00', endTime: '24:00' }).value).toMatchObject({ startMin: NOON, endMin: MIDNIGHT });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '20:00', endTime: '02:00' }).value).toMatchObject({ startMin: 780, endMin: 1140 }); // night, one day
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '07:00', endTime: '07:00' }).value).toMatchObject({ startMin: null, endMin: null });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '12:00' })).toEqual({ ok: false, message: 'กรุณาระบุเวลาเริ่มและเวลาสิ้นสุด (หรือเว้นว่างทั้งคู่ = ทั้งวัน)' });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '13:00', endTime: '12:00' })).toEqual({ ok: false, message: ORDER });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '02:00', endTime: '08:00' })).toEqual({ ok: false, message: ORDER }); // 08:00 comes before 02:00
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '25:00', endTime: '26:00' })).toEqual({ ok: false, message: 'เวลาไม่ถูกต้อง (HH:mm)' });
    });

    it('line exception: same optional range', () => {
        expect(validateLineException({ lineId: 1, date: '2026-12-07', kind: 'OFF', reason: 'r', startTime: '13:00', endTime: '17:00' }).value).toMatchObject({ startMin: 360, endMin: 600 });
        expect(validateLineException({ lineId: 1, date: '2026-12-07', kind: 'WORK', reason: 'r' }).value).toMatchObject({ startMin: null, endMin: null });
    });

    it('weekly: partial { weekday: { start, end } } as JSON; a day can not be both whole and partial', () => {
        expect(validateWeekly({ year: 2026, weekdays: [0], partial: { 6: { start: '12:00', end: '07:00' } } }).value).toEqual({ year: 2026, lineId: null, weekdays: '0', partial: '{"6":[300,1440]}' });
        expect(validateWeekly({ year: 2026, weekdays: [0] }).value.partial).toBeNull();
        expect(validateWeekly({ year: 2026, weekdays: [0], partial: { 0: { start: '12:00', end: '07:00' } } })).toEqual({ ok: false, message: 'วันเดียวกันเป็นทั้งหยุดทั้งวันและครึ่งวันไม่ได้' });
        expect(validateWeekly({ year: 2026, weekdays: [0], partial: { 7: { start: '12:00', end: '07:00' } } }).ok).toBe(false);
        expect(validateWeekly({ year: 2026, weekdays: [0], partial: { 6: { start: '07:00', end: '07:00' } } })).toEqual({ ok: false, message: 'ครึ่งวันต้องไม่ใช่ 07:00–07:00 (ใช้หยุดทั้งวันแทน)' });
    });
});

describe('holiday import with time columns', () => {
    it('parseTimeCell: text HH:mm or an Excel time (Date on 1899-12-30) → clock minutes', () => {
        expect(parseTimeCell('12:00')).toBe(720);
        expect(parseTimeCell(new Date(Date.UTC(1899, 11, 30, 13, 30)))).toBe(810);
        expect(parseTimeCell(null)).toBeNull();
        expect(parseTimeCell('')).toBeNull();
        expect(parseTimeCell('x')).toBe(undefined); // present but invalid
    });

    it('rows with times; bad time → error row', () => {
        const out = parseHolidayRows(
            [
                { row: 2, date: '2026-12-24', name: 'คริสต์มาสอีฟ', start: '12:00', end: '07:00' },
                { row: 3, date: '2026-12-31', name: 'สิ้นปี' },
                { row: 4, date: '2026-12-30', name: 'x', start: 'abc', end: '24:00' },
            ],
            new Set()
        );
        expect(out[0]).toMatchObject({ status: 'new', startMin: NOON, endMin: DAY });
        expect(out[1]).toMatchObject({ status: 'new', startMin: null, endMin: null });
        expect(out[2]).toMatchObject({ status: 'error', message: 'เวลาไม่ถูกต้อง (HH:mm)' });
    });
});
