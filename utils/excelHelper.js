const ExcelJS = require('exceljs');
const { timestamp, contentDispositionAttachment } = require('./filenameHelper');

/** Stream a single-sheet .xlsx to the response. columns = ExcelJS column defs. */
async function sendExcel(res, sheetName, columns, rows) {
    return sendExcelWorkbook(res, sheetName, [{ name: sheetName, columns, rows }]);
}

function buildWorkbook(sheets) {
    const workbook = new ExcelJS.Workbook();
    for (const { name, columns, rows } of sheets) {
        const sheet = workbook.addWorksheet(name);
        sheet.columns = columns;
        sheet.addRows(rows);
        sheet.getRow(1).font = { bold: true };
    }
    return workbook;
}

/** Multi-sheet workbook in one file. sheets = [{ name, columns, rows }, ...]. */
async function sendExcelWorkbook(res, filenameBase, sheets) {
    const workbook = buildWorkbook(sheets);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', contentDispositionAttachment(`${filenameBase}_${timestamp()}.xlsx`));
    await workbook.xlsx.write(res);
    res.end();
}

/**
 * Read an uploaded .xlsx (from express-fileupload, buffer in memory). Returns an array
 * of row arrays starting at row 2 (skips the header) — rows[i] is sheet row i + 2, blank rows
 * included (as empty arrays). Index 1 = column A (ExcelJS is 1-based; index 0 is unused).
 */
async function readExcelUploadRows(file) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.data);
    const sheet = workbook.worksheets[0];
    const rows = [];
    // includeEmpty: keep blank rows so rows[i] is sheet row i + 2 — callers report row numbers
    // from the index and drop blank rows themselves (B12c: without it a blank row shifted them).
    sheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
        if (rowNumber === 1) return;
        rows.push(row.values);
    });
    return rows;
}

/** exceljs cell value → plain value: rich text joined, formula → result, link → text. */
function cellValue(v) {
    if (v == null) return null;
    if (typeof v !== 'object' || v instanceof Date) return v;
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return cellValue(v.result);
    if (typeof v.text === 'string') return v.text;
    return null;
}

/** Same workbook as base64 — for a file that rides inside a JSON response (e.g. one-time passwords). */
async function workbookBase64(sheets) {
    return Buffer.from(await buildWorkbook(sheets).xlsx.writeBuffer()).toString('base64');
}

module.exports = { sendExcel, sendExcelWorkbook, workbookBase64, readExcelUploadRows, cellValue };
