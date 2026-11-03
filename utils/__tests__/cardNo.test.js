const { normalizeCardNo } = require('../cardNo');

describe('normalizeCardNo (reader sends 10 decimal digits — History "B2b prep")', () => {
    it('accepts exactly 10 digits and keeps leading zeros (stored as String)', () => {
        expect(normalizeCardNo('0157616269')).toBe('0157616269');
        expect(normalizeCardNo('1192853835')).toBe('1192853835');
    });

    it('trims surrounding whitespace / CR-LF the reader may append', () => {
        expect(normalizeCardNo(' 0157616269\r\n')).toBe('0157616269');
    });

    it('rejects wrong length', () => {
        expect(normalizeCardNo('157616269')).toBeNull(); // HR export that lost the leading 0
        expect(normalizeCardNo('01576162690')).toBeNull();
        expect(normalizeCardNo('')).toBeNull();
    });

    it('rejects non-digits (incl. W26 "101,02189" format and full-width digits)', () => {
        expect(normalizeCardNo('101,02189')).toBeNull();
        expect(normalizeCardNo('01576162a9')).toBeNull();
        expect(normalizeCardNo('０１５７６１６２６９')).toBeNull();
    });

    it('rejects non-strings without throwing', () => {
        expect(normalizeCardNo(157616269)).toBeNull();
        expect(normalizeCardNo(undefined)).toBeNull();
        expect(normalizeCardNo(null)).toBeNull();
        expect(normalizeCardNo({})).toBeNull();
    });
});
