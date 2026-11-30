const {
    localDate,
    opDate,
    opDayStartUtc,
    weeklyFor,
    dayStatus,
    netDowntime,
    validateHoliday,
    validateWeekly,
    parseHolidayDate,
    parseHolidayRows,
} = require('../workCalendar');

// Local time = Asia/Bangkok (+07:00). bkk('2026-11-21 22:00') → the UTC instant.
const bkk = (s) => new Date(s.replace(' ', 'T') + ':00+07:00');

// 2026-11-21 = Saturday, 2026-11-22 = Sunday, 2026-11-23 = Monday
const SUN = [{ year: 2026, lineId: null, weekdays: '0' }];

describe('localDate (Bangkok calendar day of a UTC instant)', () => {
    it('shifts by +7h', () => {
        expect(localDate(new Date('2026-11-21T16:59:59Z'))).toBe('2026-11-21');
        expect(localDate(new Date('2026-11-21T17:00:00Z'))).toBe('2026-11-22'); // local midnight
        expect(localDate(bkk('2027-01-01 00:00'))).toBe('2027-01-01');
    });
});

describe('B17 opDate / opDayStartUtc (calendar day D = D 07:00 → D+1 07:00)', () => {
    it('before 07:00 still belongs to the previous day', () => {
        expect(opDate(bkk('2026-11-22 06:59'))).toBe('2026-11-21');
        expect(opDate(bkk('2026-11-22 07:00'))).toBe('2026-11-22');
        expect(opDate(bkk('2026-11-22 00:00'))).toBe('2026-11-21'); // midnight = Saturday's night shift
        expect(opDate(bkk('2027-01-01 03:00'))).toBe('2026-12-31');
    });
    it('opDayStartUtc = 07:00 Bangkok = 00:00Z', () => {
        expect(new Date(opDayStartUtc('2026-11-22')).toISOString()).toBe('2026-11-22T00:00:00.000Z');
    });
});

describe('weeklyFor', () => {
    const rows = [
        { year: 2026, lineId: null, weekdays: '0' },
        { year: 2026, lineId: 5, weekdays: '0,6' },
        { year: 2026, lineId: 7, weekdays: '' }, // line 7 works 7 days
        { year: 2027, lineId: null, weekdays: '6,0' },
    ];

    it('factory default when the line has no row', () => {
        expect(weeklyFor(rows, 1, 2026)).toEqual([0]);
        expect(weeklyFor(rows, null, 2026)).toEqual([0]);
    });

    it('line row replaces the default set (not merged); empty = no weekly off', () => {
        expect(weeklyFor(rows, 5, 2026)).toEqual([0, 6]);
        expect(weeklyFor(rows, 7, 2026)).toEqual([]);
    });

    it('per year; year not set → null', () => {
        expect(weeklyFor(rows, 5, 2027)).toEqual([0, 6]); // falls back to 2027 default
        expect(weeklyFor(rows, 1, 2028)).toBeNull();
    });
});

describe('dayStatus (company holiday > weekly off)', () => {
    const cal = { weekly: SUN, holidays: { '2026-12-05': 'วันพ่อ', '2026-11-22': 'ตรงวันอาทิตย์' }, lineId: 1 };

    it('working day', () => {
        expect(dayStatus('2026-11-23', cal)).toEqual({ off: false, partial: false, offRanges: [], reason: null, name: null });
    });
    it('weekly off', () => {
        expect(dayStatus('2026-11-29', cal)).toEqual({ off: true, partial: false, offRanges: [[0, 1440]], reason: 'weekly', name: null });
    });
    it('company holiday (wins over weekly on the same day)', () => {
        expect(dayStatus('2026-12-05', cal)).toEqual({ off: true, partial: false, offRanges: [[0, 1440]], reason: 'holiday', name: 'วันพ่อ' });
        expect(dayStatus('2026-11-22', cal)).toEqual({ off: true, partial: false, offRanges: [[0, 1440]], reason: 'holiday', name: 'ตรงวันอาทิตย์' });
    });
    it('year without weekly settings → only holidays count', () => {
        expect(dayStatus('2028-01-02', { weekly: SUN, holidays: {}, lineId: 1 }).off).toBe(false); // a Sunday
    });
});

describe('netDowntime', () => {
    const cal = (holidays = {}, weekly = SUN, lineId = 1) => ({ weekly, holidays, lineId });

    it('spec §8.3 example: Sat 22:00 → Mon 09:00, Sunday off = 35h → 11h', () => {
        const r = netDowntime(bkk('2026-11-21 22:00'), bkk('2026-11-23 09:00'), cal());
        expect(r.grossMin).toBe(35 * 60);
        expect(r.netMin).toBe(11 * 60);
        expect(r.deducted).toEqual([{ date: '2026-11-22', minutes: 24 * 60, reason: 'weekly', name: null }]);
    });

    it('same example on a line that works Sundays → nothing deducted', () => {
        const weekly = [...SUN, { year: 2026, lineId: 9, weekdays: '' }];
        const r = netDowntime(bkk('2026-11-21 22:00'), bkk('2026-11-23 09:00'), cal({}, weekly, 9));
        expect(r.netMin).toBe(35 * 60);
        expect(r.deducted).toEqual([]);
    });

    it('starts inside an off day → only the rest of that day (to 07:00 next morning) is deducted', () => {
        const r = netDowntime(bkk('2026-11-22 15:30'), bkk('2026-11-23 10:00'), cal());
        expect(r.grossMin).toBe(18 * 60 + 30);
        expect(r.deducted).toEqual([{ date: '2026-11-22', minutes: 15 * 60 + 30, reason: 'weekly', name: null }]); // Sun 15:30 → Mon 07:00
        expect(r.netMin).toBe(3 * 60); // Mon 07:00 → 10:00
    });

    it('B17: Saturday night shift runs to Sunday 07:00 — not deducted', () => {
        const r = netDowntime(bkk('2026-11-21 20:00'), bkk('2026-11-22 06:00'), cal());
        expect(r).toEqual({ grossMin: 600, netMin: 600, deducted: [] });
    });

    it('B17 (user example): Sat 22:00 → Sun 09:00 counts to 07:00, deducts 07:00–09:00', () => {
        const r = netDowntime(bkk('2026-11-21 22:00'), bkk('2026-11-22 09:00'), cal());
        expect(r).toEqual({ grossMin: 660, netMin: 540, deducted: [{ date: '2026-11-22', minutes: 120, reason: 'weekly', name: null }] });
    });

    it('B17: Sunday night to Monday 07:00 is still Sunday (off)', () => {
        const r = netDowntime(bkk('2026-11-23 02:00'), bkk('2026-11-23 08:00'), cal());
        expect(r).toEqual({ grossMin: 360, netMin: 60, deducted: [{ date: '2026-11-22', minutes: 300, reason: 'weekly', name: null }] });
    });

    it('whole span inside one off day → 0', () => {
        const r = netDowntime(bkk('2026-11-22 08:00'), bkk('2026-11-22 11:00'), cal());
        expect(r).toEqual({ grossMin: 180, netMin: 0, deducted: [{ date: '2026-11-22', minutes: 180, reason: 'weekly', name: null }] });
    });

    it('holiday on a Sunday is deducted once (named as holiday)', () => {
        const r = netDowntime(bkk('2026-11-21 22:00'), bkk('2026-11-23 09:00'), cal({ '2026-11-22': 'พิเศษ' }));
        expect(r.netMin).toBe(11 * 60);
        expect(r.deducted).toEqual([{ date: '2026-11-22', minutes: 1440, reason: 'holiday', name: 'พิเศษ' }]);
    });

    it('consecutive off days (Sun + Mon holiday) across a month boundary', () => {
        // 2026-11-29 Sun, 2026-11-30 Mon holiday, ends Tue 2026-12-01 08:00
        const r = netDowntime(bkk('2026-11-28 20:00'), bkk('2026-12-01 08:00'), cal({ '2026-11-30': 'ชดเชย' }));
        expect(r.grossMin).toBe(60 * 60);
        expect(r.deducted.map((d) => [d.date, d.minutes, d.reason])).toEqual([
            ['2026-11-29', 1440, 'weekly'],
            ['2026-11-30', 1440, 'holiday'],
        ]);
        expect(r.netMin).toBe(12 * 60);
    });

    it('across a year boundary, each year uses its own weekly set', () => {
        // 2026: Sunday off · 2027: Sat+Sun off. 2026-12-31 Thu → 2027-01-04 Mon
        const weekly = [...SUN, { year: 2027, lineId: null, weekdays: '0,6' }];
        const r = netDowntime(bkk('2026-12-31 12:00'), bkk('2027-01-04 12:00'), cal({ '2027-01-01': 'ปีใหม่' }, weekly));
        expect(r.deducted.map((d) => [d.date, d.reason])).toEqual([
            ['2027-01-01', 'holiday'],
            ['2027-01-02', 'weekly'],
            ['2027-01-03', 'weekly'],
        ]);
        expect(r.netMin).toBe(4 * 1440 - 3 * 1440);
    });

    it('exact 07:00 edges (B17)', () => {
        // stop exactly when Sunday starts (07:00), done exactly when it ends (Mon 07:00) → all deducted
        const r = netDowntime(bkk('2026-11-22 07:00'), bkk('2026-11-23 07:00'), cal());
        expect(r).toEqual({ grossMin: 1440, netMin: 0, deducted: [{ date: '2026-11-22', minutes: 1440, reason: 'weekly', name: null }] });
        // Saturday ending exactly at Sunday 07:00 → Sunday untouched, no 0-minute entry
        const r2 = netDowntime(bkk('2026-11-21 20:00'), bkk('2026-11-22 07:00'), cal());
        expect(r2).toEqual({ grossMin: 660, netMin: 660, deducted: [] });
    });

    it('UTC: Sunday starts at 00:00Z (07:00 Bangkok); 17:00Z Saturday is still Saturday', () => {
        expect(netDowntime(new Date('2026-11-21T17:00:00Z'), new Date('2026-11-21T18:00:00Z'), cal()).netMin).toBe(60);
        expect(netDowntime(new Date('2026-11-22T00:00:00Z'), new Date('2026-11-22T01:00:00Z'), cal()).netMin).toBe(0);
    });

    it('seconds: net is rounded from exact durations', () => {
        const r = netDowntime(new Date('2026-11-23T02:00:00Z'), new Date('2026-11-23T02:10:40Z'), cal());
        expect(r).toEqual({ grossMin: 11, netMin: 11, deducted: [] });
    });

    it('zero length → 0; done before stop → RangeError', () => {
        expect(netDowntime(bkk('2026-11-23 09:00'), bkk('2026-11-23 09:00'), cal())).toEqual({ grossMin: 0, netMin: 0, deducted: [] });
        expect(() => netDowntime(bkk('2026-11-23 09:00'), bkk('2026-11-23 08:59'), cal())).toThrow(RangeError);
        expect(() => netDowntime(new Date('x'), bkk('2026-11-23 08:59'), cal())).toThrow(RangeError);
    });
});

describe('validateHoliday', () => {
    it('trims, checks a real date and name', () => {
        expect(validateHoliday({ date: '2026-12-05', name: ' วันพ่อ ' })).toEqual({ ok: true, value: { date: '2026-12-05', name: 'วันพ่อ', startMin: null, endMin: null } });
        expect(validateHoliday({ date: '2026-02-30', name: 'x' })).toEqual({ ok: false, message: 'วันที่ไม่ถูกต้อง' });
        expect(validateHoliday({ date: '05/12/2026', name: 'x' }).ok).toBe(false); // API takes ISO only
        expect(validateHoliday({ date: '2026-12-05', name: '' })).toEqual({ ok: false, message: 'กรุณากรอกชื่อวันหยุด' });
        expect(validateHoliday({ date: '2026-12-05', name: 'ก'.repeat(101) }).ok).toBe(false);
    });
});

describe('validateWeekly', () => {
    it('year, optional line, weekday list → sorted unique string', () => {
        expect(validateWeekly({ year: 2026, lineId: null, weekdays: [6, 0, 6] })).toEqual({ ok: true, value: { year: 2026, lineId: null, weekdays: '0,6', partial: null } });
        expect(validateWeekly({ year: '2026', lineId: '5', weekdays: [] })).toEqual({ ok: true, value: { year: 2026, lineId: 5, weekdays: '', partial: null } });
    });
    it('rejects bad input', () => {
        expect(validateWeekly({ year: 1999, weekdays: [] })).toEqual({ ok: false, message: 'ปีไม่ถูกต้อง' });
        expect(validateWeekly({ year: 2026, weekdays: [7] })).toEqual({ ok: false, message: 'วันในสัปดาห์ไม่ถูกต้อง' });
        expect(validateWeekly({ year: 2026, weekdays: '0' }).ok).toBe(false);
        expect(validateWeekly({ year: 2026, lineId: 'x', weekdays: [] }).ok).toBe(false);
    });
});

describe('parseHolidayDate (Excel cell)', () => {
    it('Excel date cell (UTC midnight) / ISO / D/M/YYYY, Buddhist year converted', () => {
        expect(parseHolidayDate(new Date(Date.UTC(2027, 0, 1)))).toBe('2027-01-01');
        expect(parseHolidayDate('2027-04-13')).toBe('2027-04-13');
        expect(parseHolidayDate('13/4/2027')).toBe('2027-04-13');
        expect(parseHolidayDate('13/04/2570')).toBe('2027-04-13'); // พ.ศ.
        expect(parseHolidayDate(' 1/1/2027 ')).toBe('2027-01-01');
    });
    it('invalid → null', () => {
        expect(parseHolidayDate('31/2/2027')).toBeNull();
        expect(parseHolidayDate('2027-13-01')).toBeNull();
        expect(parseHolidayDate('สงกรานต์')).toBeNull();
        expect(parseHolidayDate(null)).toBeNull();
        expect(parseHolidayDate(new Date('x'))).toBeNull();
        expect(parseHolidayDate(45000)).toBeNull();
    });
});

describe('parseHolidayRows (import preview)', () => {
    it('new / exists / error with reasons; duplicates within the file', () => {
        const rows = [
            { row: 2, date: '1/1/2027', name: 'ปีใหม่' },
            { row: 3, date: '2027-04-13', name: 'สงกรานต์' },
            { row: 4, date: 'xx', name: 'ผิด' },
            { row: 5, date: '2027-04-14', name: '' },
            { row: 6, date: '13/4/2570', name: 'ซ้ำแถว 3' },
            { row: 7, date: '2027-12-05', name: 'วันพ่อ' },
        ];
        expect(parseHolidayRows(rows, new Set(['2027-12-05']))).toEqual([
            { row: 2, date: '2027-01-01', name: 'ปีใหม่', startMin: null, endMin: null, status: 'new' },
            { row: 3, date: '2027-04-13', name: 'สงกรานต์', startMin: null, endMin: null, status: 'new' },
            { row: 4, date: null, name: 'ผิด', status: 'error', message: 'วันที่ไม่ถูกต้อง' },
            { row: 5, date: '2027-04-14', name: '', status: 'error', message: 'กรุณากรอกชื่อวันหยุด' },
            { row: 6, date: '2027-04-13', name: 'ซ้ำแถว 3', status: 'error', message: 'วันที่ซ้ำกับแถว 3' },
            { row: 7, date: '2027-12-05', name: 'วันพ่อ', startMin: null, endMin: null, status: 'exists' },
        ]);
    });
});
