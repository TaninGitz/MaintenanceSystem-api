const { bangkokDayRange } = require('../dateRange');

// Bangkok = UTC+7 → local day 2026-11-20 = 2026-11-19T17:00Z .. 2026-11-20T17:00Z
describe('bangkokDayRange (date filters as Bangkok calendar days)', () => {
    it('from..to covers both whole local days', () => {
        expect(bangkokDayRange('2026-11-20', '2026-11-20')).toEqual({
            ok: true,
            value: { gte: new Date('2026-11-19T17:00:00Z'), lt: new Date('2026-11-20T17:00:00Z') },
        });
    });

    it('only one side', () => {
        expect(bangkokDayRange('2026-11-20', undefined)).toEqual({ ok: true, value: { gte: new Date('2026-11-19T17:00:00Z') } });
        expect(bangkokDayRange(undefined, '2026-11-20')).toEqual({ ok: true, value: { lt: new Date('2026-11-20T17:00:00Z') } });
        expect(bangkokDayRange('', '')).toEqual({ ok: true, value: null });
    });

    it('month/year ends roll over', () => {
        expect(bangkokDayRange(null, '2026-12-31').value.lt).toEqual(new Date('2026-12-31T17:00:00Z'));
        expect(bangkokDayRange('2027-01-01', null).value.gte).toEqual(new Date('2026-12-31T17:00:00Z'));
    });

    it('rejects bad dates and a reversed range', () => {
        expect(bangkokDayRange('2026-02-30', null)).toEqual({ ok: false, message: 'วันที่ไม่ถูกต้อง' });
        expect(bangkokDayRange('20/11/2026', null).ok).toBe(false);
        expect(bangkokDayRange('2026-11-21', '2026-11-20')).toEqual({ ok: false, message: 'วันที่เริ่มต้องไม่เกินวันที่สิ้นสุด' });
    });
});
