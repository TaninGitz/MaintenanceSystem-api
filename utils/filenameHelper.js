// Pure helpers for building export filenames + HTTP headers. No I/O — unit-tested
// (utils/__tests__/filenameHelper.test.js). This is the "pure function → unit test"
// discipline in TEST_PLAN.md.

/** Compact timestamp for filenames: YYYYMMDDHHmmss (local time). */
function timestamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return (
        `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
        `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
    );
}

/** Strip characters that are illegal in filenames on Windows/macOS/Linux. */
function sanitizeFilenamePart(value) {
    return String(value).replace(/[\\/:*?"<>|]/g, '-').trim();
}

/**
 * Content-Disposition for a download, RFC 6266 compliant.
 * Node's http module throws "Invalid character in header content" if a header value
 * contains non-Latin1 chars (e.g. Thai names). So we send BOTH an ASCII fallback
 * (filename="...") AND the real UTF-8 name (filename*=UTF-8''...).
 */
function contentDispositionAttachment(filename) {
    const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_');
    return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** base + optional filter parts + timestamp + ext → "base_partA-partB_20260101120000.xlsx" */
function buildExportFilename(base, filterParts, ext, date = new Date()) {
    const cleanParts = (filterParts || [])
        .filter((p) => p && String(p).trim() !== '')
        .map(sanitizeFilenamePart);
    const middle = cleanParts.length ? '_' + cleanParts.join('-') : '';
    return `${base}${middle}_${timestamp(date)}.${ext}`;
}

module.exports = { timestamp, sanitizeFilenamePart, contentDispositionAttachment, buildExportFilename };
