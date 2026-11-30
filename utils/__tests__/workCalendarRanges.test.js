// B15 — off ranges within a day (half-day holidays, weekly "off from HH:mm", line OFF / WORK ranges).
// The whole-day behaviour stays covered by workCalendar.test.js (unchanged).
const W = require('../workCalendar');
const { parseHHmm, minToHHmm, dayStatus, normalDayStatus, netDowntime, isOffAt, exceptionEffectError, validateHoliday, validateWeekly, validateLineException, parseHolidayRows, parseTimeCell } = W;

const at = (s) => new Date(s); // ISO with +07:00
const DAY = 1440;
// 2026-12-05 is a Saturday, 2026-12-07 a Monday
const weekly = (partial = null, weekdays = '0') => [{ year: 2026, lineId: null, weekdays, partial }];
const cal = (over = {}) => ({ lineId: 1, weekly: weekly(), holidays: {}, exceptions: {}, ...over });

describe('parseHHmm / minToHHmm', () => {
    it('HH:mm → minutes of the day; 24:00 allowed as an end', () => {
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

describe('normalDayStatus with ranges', () => {
    it('no range anywhere = same answers as before (string holiday = whole day)', () => {
        expect(normalDayStatus('2026-12-07', cal())).toMatchObject({ off: false, partial: false, offRanges: [] });
        expect(normalDayStatus('2026-12-06', cal())).toMatchObject({ off: true, partial: false, offRanges: [[0, DAY]], reason: 'weekly' });
        expect(normalDayStatus('2026-12-07', cal({ holidays: { '2026-12-07': 'วันหยุด' } }))).toMatchObject({ off: true, offRanges: [[0, DAY]], reason: 'holiday', name: 'วันหยุด' });
    });

    it('half-day company holiday (12:00–24:00) on a working day', () => {
        const st = normalDayStatus('2026-12-07', cal({ holidays: { '2026-12-07': { name: 'ครึ่งวัน', range: [720, DAY] } } }));
        expect(st).toEqual({ off: false, partial: true, offRanges: [[720, DAY]], reason: 'holiday', name: 'ครึ่งวัน' });
    });

    it('weekly partial: Saturday off from 12:00 every week', () => {
        const c = cal({ weekly: weekly(JSON.stringify({ 6: [720, DAY] })) });
        expect(normalDayStatus('2026-12-05', c)).toMatchObject({ off: false, partial: true, offRanges: [[720, DAY]], reason: 'weekly' });
        expect(normalDayStatus('2026-12-06', c)).toMatchObject({ off: true, reason: 'weekly' }); // Sunday still whole
        expect(normalDayStatus('2026-12-07', c)).toMatchObject({ off: false, partial: false });
    });

    it('a per-line weekly row replaces the default set including its partials', () => {
        const c = cal({ weekly: [...weekly(JSON.stringify({ 6: [720, DAY] })), { year: 2026, lineId: 1, weekdays: '0', partial: null }] });
        expect(normalDayStatus('2026-12-05', c).partial).toBe(false);
    });

    it('holiday range ∪ weekly range; overlapping or touching ranges merge', () => {
        const c = cal({ weekly: weekly(JSON.stringify({ 6: [720, DAY] })), holidays: { '2026-12-05': { name: 'x', range: [480, 780] } } });
        expect(normalDayStatus('2026-12-05', c).offRanges).toEqual([[480, DAY]]);
    });

    it('ranges covering the whole day = off (not partial)', () => {
        const c = cal({ weekly: weekly(JSON.stringify({ 6: [720, DAY] })), holidays: { '2026-12-05': { name: 'x', range: [0, 720] } } });
        expect(normalDayStatus('2026-12-05', c)).toMatchObject({ off: true, partial: false, offRanges: [[0, DAY]] });
    });
});

describe('dayStatus — line exceptions with ranges', () => {
    it('OFF range on a working day = that range off', () => {
        const st = dayStatus('2026-12-07', cal({ exceptions: { '2026-12-07': { kind: 'OFF', reason: 'ไฟดับ', range: [780, 1020] } } }));
        expect(st).toMatchObject({ off: false, partial: true, offRanges: [[780, 1020]], reason: 'line_off', name: 'ไฟดับ' });
        expect(st.base).toMatchObject({ off: false, offRanges: [] });
    });

    it('OFF range adds to a half-day holiday', () => {
        const st = dayStatus('2026-12-07', cal({ holidays: { '2026-12-07': { name: 'h', range: [720, DAY] } }, exceptions: { '2026-12-07': { kind: 'OFF', reason: 'r', range: [480, 600] } } }));
        expect(st.offRanges).toEqual([[480, 600], [720, DAY]]);
    });

    it('WORK range = OT for part of an off day', () => {
        const st = dayStatus('2026-12-06', cal({ exceptions: { '2026-12-06': { kind: 'WORK', reason: 'OT เช้า', range: [480, 720] } } }));
        expect(st).toMatchObject({ off: false, partial: true, offRanges: [[0, 480], [720, DAY]], reason: 'line_work' });
    });

    it('whole-day OFF / WORK behave as before', () => {
        expect(dayStatus('2026-12-07', cal({ exceptions: { '2026-12-07': { kind: 'OFF', reason: 'r' } } }))).toMatchObject({ off: true, offRanges: [[0, DAY]] });
        expect(dayStatus('2026-12-06', cal({ exceptions: { '2026-12-06': { kind: 'WORK', reason: 'r' } } }))).toMatchObject({ off: false, partial: false, offRanges: [] });
    });

    it('WORK whole day on a half-day holiday clears it', () => {
        const st = dayStatus('2026-12-07', cal({ holidays: { '2026-12-07': { name: 'h', range: [720, DAY] } }, exceptions: { '2026-12-07': { kind: 'WORK', reason: 'r' } } }));
        expect(st.offRanges).toEqual([]);
    });
});

describe('netDowntime with ranges', () => {
    it('half-day holiday: only the afternoon is deducted', () => {
        const c = cal({ holidays: { '2026-12-07': { name: 'ครึ่งวัน', range: [720, DAY] } } });
        const r = netDowntime(at('2026-12-07T10:00:00+07:00'), at('2026-12-07T15:00:00+07:00'), c);
        expect(r).toMatchObject({ grossMin: 300, netMin: 120 });
        expect(r.deducted).toEqual([{ date: '2026-12-07', minutes: 180, reason: 'holiday', name: 'ครึ่งวัน', ranges: [[720, DAY]] }]);
    });

    it('stop inside the off range, done after it → only the overlap', () => {
        const c = cal({ exceptions: { '2026-12-07': { kind: 'OFF', reason: 'ไฟดับ', range: [780, 1020] } } });
        expect(netDowntime(at('2026-12-07T14:00:00+07:00'), at('2026-12-07T18:00:00+07:00'), c).netMin).toBe(240 - 180);
    });

    it('across midnight into a Saturday that is off from 12:00 and a Sunday off', () => {
        const c = cal({ weekly: weekly(JSON.stringify({ 6: [720, DAY] })) });
        // Fri 22:00 → Mon 02:00 = 52 h; Sat 12:00–24:00 (12 h) + Sun 24 h deducted
        const r = netDowntime(at('2026-12-04T22:00:00+07:00'), at('2026-12-07T02:00:00+07:00'), c);
        expect(r.grossMin).toBe(52 * 60);
        expect(r.netMin).toBe(52 * 60 - 36 * 60);
        expect(r.deducted.map((d) => [d.date, d.minutes])).toEqual([['2026-12-05', 720], ['2026-12-06', 1440]]);
        expect(r.deducted[1].ranges).toBeUndefined(); // whole day: no ranges listed
    });

    it('WORK range on a Sunday: only the non-OT part is deducted', () => {
        const c = cal({ exceptions: { '2026-12-06': { kind: 'WORK', reason: 'OT', range: [480, 1020] } } });
        const r = netDowntime(at('2026-12-06T06:00:00+07:00'), at('2026-12-06T20:00:00+07:00'), c);
        expect(r.netMin).toBe(840 - (120 + 180)); // 06–08 and 17–20 off
        expect(r.deducted[0].ranges).toEqual([[0, 480], [1020, DAY]]);
    });

    it('two disjoint ranges in one day (exception OFF + half-day holiday)', () => {
        const c = cal({ holidays: { '2026-12-07': { name: 'h', range: [960, DAY] } }, exceptions: { '2026-12-07': { kind: 'OFF', reason: 'r', range: [600, 660] } } });
        expect(netDowntime(at('2026-12-07T09:00:00+07:00'), at('2026-12-07T17:00:00+07:00'), c).netMin).toBe(480 - 60 - 60);
    });

    it('a stop exactly at the boundaries deducts nothing extra (half-open ranges)', () => {
        const c = cal({ holidays: { '2026-12-07': { name: 'h', range: [720, DAY] } } });
        expect(netDowntime(at('2026-12-07T08:00:00+07:00'), at('2026-12-07T12:00:00+07:00'), c).netMin).toBe(240);
        expect(netDowntime(at('2026-12-07T12:00:00+07:00'), at('2026-12-07T12:00:00+07:00'), c)).toMatchObject({ grossMin: 0, netMin: 0, deducted: [] });
    });
});

describe('isOffAt (escalation: is the line off right now?)', () => {
    const c = cal({ holidays: { '2026-12-07': { name: 'h', range: [720, DAY] } } });
    it('inside / outside the off range; whole off days; normal days', () => {
        expect(isOffAt(at('2026-12-07T11:59:00+07:00'), c)).toBe(false);
        expect(isOffAt(at('2026-12-07T12:00:00+07:00'), c)).toBe(true);
        expect(isOffAt(at('2026-12-07T23:59:00+07:00'), c)).toBe(true);
        expect(isOffAt(at('2026-12-06T09:00:00+07:00'), c)).toBe(true);
        expect(isOffAt(at('2026-12-08T09:00:00+07:00'), c)).toBe(false);
    });
});

describe('exceptionEffectError with ranges (must change the day)', () => {
    const base = (offRanges) => ({ off: offRanges.length === 1 && offRanges[0][0] === 0 && offRanges[0][1] === DAY, offRanges });
    it('OFF: whole day refused only when the day is already fully off; a range refused when already off', () => {
        expect(exceptionEffectError('OFF', base([[0, DAY]]), null)).toBe('วันนี้เป็นวันหยุดของไลน์อยู่แล้ว');
        expect(exceptionEffectError('OFF', base([[720, DAY]]), null)).toBeNull();
        expect(exceptionEffectError('OFF', base([[720, DAY]]), [780, 900])).toBe('ช่วงเวลานี้เป็นเวลาหยุดของไลน์อยู่แล้ว');
        expect(exceptionEffectError('OFF', base([[720, DAY]]), [600, 780])).toBeNull();
    });
    it('WORK: needs some off time in the day / in the range', () => {
        expect(exceptionEffectError('WORK', base([]), null)).toBe('วันนี้เป็นวันทำงานของไลน์อยู่แล้ว');
        expect(exceptionEffectError('WORK', base([[720, DAY]]), null)).toBeNull();
        expect(exceptionEffectError('WORK', base([[720, DAY]]), [480, 720])).toBe('ช่วงเวลานี้เป็นเวลาทำงานของไลน์อยู่แล้ว');
        expect(exceptionEffectError('WORK', base([[720, DAY]]), [480, 780])).toBeNull();
    });
    it('2-argument calls keep the old whole-day meaning', () => {
        expect(exceptionEffectError('OFF', { off: true })).toBe('วันนี้เป็นวันหยุดของไลน์อยู่แล้ว');
        expect(exceptionEffectError('WORK', { off: false })).toBe('วันนี้เป็นวันทำงานของไลน์อยู่แล้ว');
    });
});

describe('validation with times', () => {
    it('holiday: optional startTime / endTime (both or neither); 00:00–24:00 = whole day', () => {
        expect(validateHoliday({ date: '2026-12-07', name: 'h' }).value).toEqual({ date: '2026-12-07', name: 'h', startMin: null, endMin: null });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '12:00', endTime: '24:00' }).value).toMatchObject({ startMin: 720, endMin: 1440 });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '00:00', endTime: '24:00' }).value).toMatchObject({ startMin: null, endMin: null });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '12:00' })).toEqual({ ok: false, message: 'กรุณาระบุเวลาเริ่มและเวลาสิ้นสุด (หรือเว้นว่างทั้งคู่ = ทั้งวัน)' });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '13:00', endTime: '12:00' })).toEqual({ ok: false, message: 'เวลาสิ้นสุดต้องหลังเวลาเริ่ม (ไม่ข้ามเที่ยงคืน)' });
        expect(validateHoliday({ date: '2026-12-07', name: 'h', startTime: '25:00', endTime: '26:00' })).toEqual({ ok: false, message: 'เวลาไม่ถูกต้อง (HH:mm)' });
    });

    it('line exception: same optional range', () => {
        expect(validateLineException({ lineId: 1, date: '2026-12-07', kind: 'OFF', reason: 'r', startTime: '13:00', endTime: '17:00' }).value).toMatchObject({ startMin: 780, endMin: 1020 });
        expect(validateLineException({ lineId: 1, date: '2026-12-07', kind: 'WORK', reason: 'r' }).value).toMatchObject({ startMin: null, endMin: null });
    });

    it('weekly: partial { weekday: { start, end } } as JSON; a day can not be both whole and partial', () => {
        expect(validateWeekly({ year: 2026, weekdays: [0], partial: { 6: { start: '12:00', end: '24:00' } } }).value).toEqual({ year: 2026, lineId: null, weekdays: '0', partial: '{"6":[720,1440]}' });
        expect(validateWeekly({ year: 2026, weekdays: [0] }).value.partial).toBeNull();
        expect(validateWeekly({ year: 2026, weekdays: [0], partial: { 0: { start: '12:00', end: '24:00' } } })).toEqual({ ok: false, message: 'วันเดียวกันเป็นทั้งหยุดทั้งวันและครึ่งวันไม่ได้' });
        expect(validateWeekly({ year: 2026, weekdays: [0], partial: { 7: { start: '12:00', end: '24:00' } } }).ok).toBe(false);
        expect(validateWeekly({ year: 2026, weekdays: [0], partial: { 6: { start: '00:00', end: '24:00' } } })).toEqual({ ok: false, message: 'ครึ่งวันต้องไม่ใช่ 00:00–24:00 (ใช้หยุดทั้งวันแทน)' });
    });
});

describe('holiday import with time columns', () => {
    it('parseTimeCell: text HH:mm or an Excel time (Date on 1899-12-30)', () => {
        expect(parseTimeCell('12:00')).toBe(720);
        expect(parseTimeCell(new Date(Date.UTC(1899, 11, 30, 13, 30)))).toBe(810);
        expect(parseTimeCell(null)).toBeNull();
        expect(parseTimeCell('')).toBeNull();
        expect(parseTimeCell('x')).toBe(undefined); // present but invalid
    });

    it('rows with times; bad time → error row', () => {
        const out = parseHolidayRows(
            [
                { row: 2, date: '2026-12-24', name: 'คริสต์มาสอีฟ', start: '12:00', end: '24:00' },
                { row: 3, date: '2026-12-31', name: 'สิ้นปี' },
                { row: 4, date: '2026-12-30', name: 'x', start: 'abc', end: '24:00' },
            ],
            new Set()
        );
        expect(out[0]).toMatchObject({ status: 'new', startMin: 720, endMin: 1440 });
        expect(out[1]).toMatchObject({ status: 'new', startMin: null, endMin: null });
        expect(out[2]).toMatchObject({ status: 'error', message: 'เวลาไม่ถูกต้อง (HH:mm)' });
    });
});
