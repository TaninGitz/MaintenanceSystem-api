// Working calendar + net downtime (B5, spec §5.4 / §8.3). Pure — callers load the rows.
//
// * Timestamps are UTC; calendar days are Asia/Bangkok local dates (+07:00, no DST).
// * A working day counts all 24 h (spec §15 #9 decided 2026-11-20); no intra-day breaks (#12).
// * Precedence: line exception (B5b: OFF = line-only day off, WORK = OT) > company holiday >
//   weekly off. A day with an exception also carries `base` = what it would be without it.
// * Weekly off is set per year: factory default (lineId null) + optional per-line row that
//   REPLACES the default set ('' = the line works 7 days). Year not set → no weekly off.
//
// cal = { weekly: [{ year, lineId, weekdays: '0,6' }], holidays: { 'YYYY-MM-DD': name },
//         exceptions: { 'YYYY-MM-DD': { kind, reason } } (of cal.lineId; optional), lineId }
const TZ_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const NAME_MAX = 100;
const REASON_MAX = 200;
const EXCEPTION_KINDS = ['OFF', 'WORK'];

const isValidDate = (d) => d instanceof Date && !Number.isNaN(d.getTime());
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

function localDate(utc) {
    return new Date(utc.getTime() + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

// UTC instant of local midnight starting that calendar day.
function dayStartUtc(dateStr) {
    return Date.parse(`${dateStr}T00:00:00Z`) - TZ_OFFSET_MS;
}

function nextDate(dateStr) {
    return new Date(Date.parse(`${dateStr}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}

// 'YYYY-MM-DD' if y/m/d is a real calendar date, else null.
function realDate(y, m, d) {
    if (!(y >= 1900 && y <= 2200)) return null;
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? ymd(y, m, d) : null;
}

function weeklyFor(rows, lineId, year) {
    const pick = (lid) => rows.find((r) => r.year === year && (r.lineId ?? null) === lid);
    const row = (lineId != null && pick(lineId)) || pick(null);
    if (!row) return null;
    return row.weekdays === '' ? [] : row.weekdays.split(',').map(Number).sort((a, b) => a - b);
}

function dayStatus(dateStr, cal) {
    const base = normalDayStatus(dateStr, cal);
    const ex = cal.exceptions?.[dateStr];
    if (!ex) return base;
    return ex.kind === 'OFF'
        ? { off: true, reason: 'line_off', name: ex.reason, base }
        : { off: false, reason: 'line_work', name: ex.reason, base };
}

// Company holiday > weekly off — the day without any line exception.
function normalDayStatus(dateStr, cal) {
    const holiday = cal.holidays[dateStr];
    if (holiday !== undefined) return { off: true, reason: 'holiday', name: holiday };
    const weekday = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
    const weekly = weeklyFor(cal.weekly, cal.lineId ?? null, Number(dateStr.slice(0, 4)));
    if (weekly && weekly.includes(weekday)) return { off: true, reason: 'weekly', name: null };
    return { off: false, reason: null, name: null };
}

// Downtime between stoppedAt and doneAt minus the parts that fall on the line's off days.
function netDowntime(stoppedAt, doneAt, cal) {
    if (!isValidDate(stoppedAt) || !isValidDate(doneAt)) throw new RangeError('invalid timestamp');
    const start = stoppedAt.getTime();
    const end = doneAt.getTime();
    if (end < start) throw new RangeError('doneAt is before stoppedAt');

    const deducted = [];
    let deductedMs = 0;
    for (let day = localDate(stoppedAt); dayStartUtc(day) < end; day = nextDate(day)) {
        const s = dayStartUtc(day);
        const overlap = Math.min(end, s + DAY_MS) - Math.max(start, s);
        if (overlap <= 0) continue;
        const st = dayStatus(day, cal);
        if (!st.off) continue;
        deductedMs += overlap;
        deducted.push({ date: day, minutes: Math.round(overlap / 60000), reason: st.reason, name: st.name });
    }
    return { grossMin: Math.round((end - start) / 60000), netMin: Math.round((end - start - deductedMs) / 60000), deducted };
}

function validateHoliday(body) {
    const raw = typeof body?.date === 'string' ? body.date.trim() : '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    const date = m && realDate(+m[1], +m[2], +m[3]);
    if (!date) return { ok: false, message: 'วันที่ไม่ถูกต้อง' };
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) return { ok: false, message: 'กรุณากรอกชื่อวันหยุด' };
    if (name.length > NAME_MAX) return { ok: false, message: `ชื่อวันหยุดต้องไม่เกิน ${NAME_MAX} ตัวอักษร` };
    return { ok: true, value: { date, name } };
}

function validateWeekly(body) {
    const year = Number(body?.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return { ok: false, message: 'ปีไม่ถูกต้อง' };
    let lineId = null;
    if (body.lineId != null && body.lineId !== '') {
        lineId = Number(body.lineId);
        if (!Number.isInteger(lineId) || lineId <= 0) return { ok: false, message: 'ไลน์ไม่ถูกต้อง' };
    }
    const days = body.weekdays;
    if (!Array.isArray(days) || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return { ok: false, message: 'วันในสัปดาห์ไม่ถูกต้อง' };
    return { ok: true, value: { year, lineId, weekdays: [...new Set(days)].sort((a, b) => a - b).join(',') } };
}

// body { lineId, date: 'YYYY-MM-DD', kind: 'OFF'|'WORK', reason } → { ok, value | message }.
function validateLineException(body) {
    const lineId = Number(body?.lineId);
    if (!Number.isInteger(lineId) || lineId <= 0) return { ok: false, message: 'ไลน์ไม่ถูกต้อง' };
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof body?.date === 'string' ? body.date.trim() : '');
    const date = m && realDate(+m[1], +m[2], +m[3]);
    if (!date) return { ok: false, message: 'วันที่ไม่ถูกต้อง' };
    if (!EXCEPTION_KINDS.includes(body?.kind)) return { ok: false, message: 'ประเภทไม่ถูกต้อง' };
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!reason) return { ok: false, message: 'กรุณากรอกเหตุผล' };
    if (reason.length > REASON_MAX) return { ok: false, message: `เหตุผลต้องไม่เกิน ${REASON_MAX} ตัวอักษร` };
    return { ok: true, value: { lineId, date, kind: body.kind, reason } };
}

// An exception must change the day: OFF only on a normal working day, WORK only on an off day.
// base = normalDayStatus of that day. null = fine, else the message.
function exceptionEffectError(kind, base) {
    if (kind === 'OFF' && base.off) return 'วันนี้เป็นวันหยุดของไลน์อยู่แล้ว';
    if (kind === 'WORK' && !base.off) return 'วันนี้เป็นวันทำงานของไลน์อยู่แล้ว';
    return null;
}

// Who may set/remove a line exception on `date` (user = req.user, today = Bangkok 'YYYY-MM-DD').
// calendar.line required. SUP (= maintenance supervisor, spec §3 — owns no line) any line, today
// onward; ADMIN (calendar.company) past days too — editing the past rewrites downtime of
// finished repairs (user decisions 2026-11-20).
function canEditLineDay(user, date, today) {
    const perms = user?.permissions ?? [];
    if (!perms.includes('calendar.line')) return false;
    return perms.includes('calendar.company') || date >= today;
}

// Excel cell → 'YYYY-MM-DD' or null. Date cells arrive as UTC-midnight Dates (exceljs);
// text may be ISO or D/M/YYYY, with a Buddhist year (> 2400) converted (−543).
function parseHolidayDate(v) {
    if (v instanceof Date) return isValidDate(v) ? realDate(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate()) : null;
    if (typeof v !== 'string') return null;
    const s = v.trim();
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
    if (m) return realDate(+m[1], +m[2], +m[3]);
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (!m) return null;
    const y = +m[3] > 2400 ? +m[3] - 543 : +m[3];
    return realDate(y, +m[2], +m[1]);
}

// Import preview. rows = [{ row, date (raw cell), name (raw) }]; existing = Set of dates in DB.
function parseHolidayRows(rows, existing) {
    const seen = new Map();
    return rows.map(({ row, date: rawDate, name: rawName }) => {
        const date = parseHolidayDate(rawDate);
        const name = rawName == null ? '' : String(rawName).trim();
        if (!date) return { row, date: null, name, status: 'error', message: 'วันที่ไม่ถูกต้อง' };
        const check = validateHoliday({ date, name });
        if (!check.ok) return { row, date, name, status: 'error', message: check.message };
        if (seen.has(date)) return { row, date, name, status: 'error', message: `วันที่ซ้ำกับแถว ${seen.get(date)}` };
        seen.set(date, row);
        return { row, date, name, status: existing.has(date) ? 'exists' : 'new' };
    });
}

module.exports = {
    localDate,
    dayStartUtc,
    weeklyFor,
    dayStatus,
    normalDayStatus,
    netDowntime,
    validateHoliday,
    validateWeekly,
    validateLineException,
    exceptionEffectError,
    canEditLineDay,
    parseHolidayDate,
    parseHolidayRows,
};
