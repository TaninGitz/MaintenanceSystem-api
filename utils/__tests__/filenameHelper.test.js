const {
    timestamp,
    sanitizeFilenamePart,
    contentDispositionAttachment,
    buildExportFilename,
} = require('../filenameHelper');

const FIXED = new Date(2026, 0, 2, 3, 4, 5); // 2026-01-02 03:04:05 local

describe('timestamp', () => {
    it('pads every field to a fixed-width YYYYMMDDHHmmss', () => {
        expect(timestamp(FIXED)).toBe('20260102030405');
    });
});

describe('sanitizeFilenamePart', () => {
    it('replaces illegal filename characters with a dash', () => {
        expect(sanitizeFilenamePart('a/b:c*d?"e<f>g|h')).toBe('a-b-c-d--e-f-g-h');
    });
    it('trims surrounding whitespace', () => {
        expect(sanitizeFilenamePart('  hello  ')).toBe('hello');
    });
});

describe('contentDispositionAttachment', () => {
    it('emits an ASCII fallback plus a UTF-8 encoded name (RFC 6266)', () => {
        const header = contentDispositionAttachment('รายงาน.xlsx');
        expect(header).toContain('filename="______.xlsx"'); // non-ASCII → underscores
        expect(header).toContain("filename*=UTF-8''" + encodeURIComponent('รายงาน.xlsx'));
    });
    it('keeps a plain ASCII name intact', () => {
        expect(contentDispositionAttachment('report.xlsx')).toContain('filename="report.xlsx"');
    });
});

describe('buildExportFilename', () => {
    it('joins base + filter parts + timestamp + ext', () => {
        expect(buildExportFilename('report', ['LineA', 'ShiftB'], 'xlsx', FIXED)).toBe(
            'report_LineA-ShiftB_20260102030405.xlsx'
        );
    });
    it('omits the middle segment when there are no filter parts', () => {
        expect(buildExportFilename('report', [], 'xlsx', FIXED)).toBe('report_20260102030405.xlsx');
    });
    it('drops null/blank filter parts', () => {
        expect(buildExportFilename('report', [null, '', '  ', 'X'], 'csv', FIXED)).toBe(
            'report_X_20260102030405.csv'
        );
    });
});
