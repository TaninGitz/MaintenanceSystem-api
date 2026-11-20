const { cellValue } = require('../excelHelper');

describe('cellValue (normalise an exceljs cell value)', () => {
    it('plain values pass through', () => {
        const d = new Date(Date.UTC(2027, 0, 1));
        expect(cellValue('ปีใหม่')).toBe('ปีใหม่');
        expect(cellValue(d)).toBe(d);
        expect(cellValue(5)).toBe(5);
        expect(cellValue(undefined)).toBeNull();
        expect(cellValue(null)).toBeNull();
    });

    it('rich text → joined text, formula → result, hyperlink → text', () => {
        expect(cellValue({ richText: [{ text: 'วัน' }, { text: 'พ่อ' }] })).toBe('วันพ่อ');
        expect(cellValue({ formula: 'A1', result: '2027-01-01' })).toBe('2027-01-01');
        expect(cellValue({ text: 'link', hyperlink: 'http://x' })).toBe('link');
        expect(cellValue({ error: '#REF!' })).toBeNull();
    });
});
