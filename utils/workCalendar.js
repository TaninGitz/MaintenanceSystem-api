// Working calendar + net downtime (B5, spec §5.4 / §8.3). Pure — callers load the rows.
//
// * Timestamps are UTC; calendar days are Asia/Bangkok local dates (+07:00, no DST).
// * A working day counts all 24 h (spec §15 #9 decided 2026-11-20); no intra-day breaks (#12).
// * Precedence: line exception (B5b: OFF = line-only day off, WORK = OT) > company holiday >
//   weekly off. A day with an exception also carries `base` = what it would be without it.
// * Weekly off is set per year: factory default (lineId null) + optional per-line row that
//   REPLACES the default set ('' = the line works 7 days). Year not set → no weekly off.
//
// * B15 (user 2026-11-30): a day has OFF RANGES — minutes of the local day, half-open [start, end),
//   whole day = [0, 1440). base = weekly ∪ company holiday; line exception OFF = base ∪ range,
//   WORK = base − range (no range = whole day, as before). Ranges never cross midnight.
//
// * B17 (user 2026-11-30): the working day starts at 07:00 (every line, D-shift) — calendar day D =
//   D 07:00 → D+1 07:00 ("operational day", opDate). Off ranges are minutes since 07:00 (0 … 1440);
//   people type / read clock times in that order (clockToOp / opToHHmm), e.g. "off from 12:00" =
//   12:00–07:00 = [300, 1440]. A constant, not a setting: changing it moves every downtime → recompute.
//   Date FILTERS (lists, reports, logs) stay on midnight days: localDate / dayStartUtc.
//
// cal = { weekly: [{ year, lineId, weekdays: '0,6', partial: '{"6":[300,1440]}' | null }],
//         holidays: { 'YYYY-MM-DD': name | { name, range: [s, e] | null } },
//         exceptions: { 'YYYY-MM-DD': { kind, reason, range?: [s, e] | null } } (of cal.lineId), lineId }
const TZ_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const NAME_MAX = 100;
const REASON_MAX = 200;
const EXCEPTION_KINDS = ['OFF', 'WORK'];
const DAY_MIN = 1440;
const WHOLE = [[0, DAY_MIN]];
const DAY_START_MIN = 7 * 60; // B17: 07:00
const DAY_START_MS = DAY_START_MIN * 60000;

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

// B17: the operational (calendar) day of an instant — before 07:00 belongs to the day before.
function opDate(utc) {
    return localDate(new Date(utc.getTime() - DAY_START_MS));
}

// B17: UTC instant when operational day D starts (D 07:00 Bangkok).
function opDayStartUtc(dateStr) {
    return dayStartUtc(dateStr) + DAY_START_MS;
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

function weeklyRow(rows, lineId, year) {
    const pick = (lid) => rows.find((r) => r.year === year && (r.lineId ?? null) === lid);
    return (lineId != null && pick(lineId)) || pick(null) || null;
}

function weeklyFor(rows, lineId, year) {
    const row = weeklyRow(rows, lineId, year);
    if (!row) return null;
    return row.weekdays === '' ? [] : row.weekdays.split(',').map(Number).sort((a, b) => a - b);
}

// 'HH:mm' (00:00 … 24:00) → minutes of the day, else null.
function parseHHmm(v) {
    if (typeof v !== 'string') return null;
    const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
    if (!m) return null;
    const h = +m[1];
    const min = +m[2];
    if (min > 59 || h > 24 || (h === 24 && min !== 0)) return null;
    return h * 60 + min;
}
const minToHHmm = (n) => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;

// B17: clock minutes (0 … 1440) → minutes since 07:00. As an end, 07:00 is the end of the day (1440).
function clockToOp(clock, isEnd) {
    const op = (clock - DAY_START_MIN + DAY_MIN) % DAY_MIN;
    return isEnd && op === 0 ? DAY_MIN : op;
}
// B17: minutes since 07:00 → 'HH:mm' clock; an end at midnight reads 24:00.
function opToHHmm(op, isEnd = false) {
    const clock = (op + DAY_START_MIN) % DAY_MIN;
    return isEnd && clock === 0 ? '24:00' : minToHHmm(clock);
}

// Sorted, merged (overlapping or touching) ranges.
function union(ranges) {
    const out = [];
    for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
        const last = out[out.length - 1];
        if (last && a <= last[1]) last[1] = Math.max(last[1], b);
        else out.push([a, b]);
    }
    return out;
}
// ranges − [a, b)
function minus(ranges, [a, b]) {
    const out = [];
    for (const [s, e] of ranges) {
        if (e <= a || s >= b) out.push([s, e]);
        else {
            if (s < a) out.push([s, a]);
            if (e > b) out.push([b, e]);
        }
    }
    return out;
}
const isWhole = (ranges) => ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] === DAY_MIN;
const overlapMin = (ranges, [a, b]) => ranges.reduce((t, [s, e]) => t + Math.max(0, Math.min(e, b) - Math.max(s, a)), 0);
const statusOf = (offRanges, reason, name) => ({ off: isWhole(offRanges), partial: offRanges.length > 0 && !isWhole(offRanges), offRanges, reason, name });

// Off ranges of the weekly set for that weekday (whole day / partial / none).
function weeklyOffRanges(dateStr, cal) {
    const row = weeklyRow(cal.weekly, cal.lineId ?? null, Number(dateStr.slice(0, 4)));
    if (!row) return [];
    const weekday = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
    if (row.weekdays !== '' && row.weekdays.split(',').map(Number).includes(weekday)) return WHOLE;
    const partial = row.partial ? JSON.parse(row.partial) : {};
    return partial[weekday] ? [partial[weekday]] : [];
}

function dayStatus(dateStr, cal) {
    const base = normalDayStatus(dateStr, cal);
    const ex = cal.exceptions?.[dateStr];
    if (!ex) return base;
    const range = ex.range ?? null;
    if (ex.kind === 'OFF') return { ...statusOf(range ? union([...base.offRanges, range]) : WHOLE, 'line_off', ex.reason), base };
    return { ...statusOf(range ? minus(base.offRanges, range) : [], 'line_work', ex.reason), base };
}

// Company holiday > weekly off — the day without any line exception.
function normalDayStatus(dateStr, cal) {
    const weekly = weeklyOffRanges(dateStr, cal);
    const raw = cal.holidays[dateStr];
    if (raw !== undefined) {
        const h = typeof raw === 'string' ? { name: raw, range: null } : raw; // string = whole day (pre-B15 shape)
        return statusOf(h.range ? union([...weekly, h.range]) : WHOLE, 'holiday', h.name);
    }
    return statusOf(weekly, weekly.length ? 'weekly' : null, null);
}

// Is the line off at this instant? (escalation, B15: "ดูเวลาตอนนั้น")
function isOffAt(utc, cal) {
    const date = opDate(utc);
    const minute = Math.floor((utc.getTime() - opDayStartUtc(date)) / 60000);
    return dayStatus(date, cal).offRanges.some(([s, e]) => minute >= s && minute < e);
}

// Downtime between stoppedAt and doneAt minus the parts that fall on the line's off days.
function netDowntime(stoppedAt, doneAt, cal) {
    if (!isValidDate(stoppedAt) || !isValidDate(doneAt)) throw new RangeError('invalid timestamp');
    const start = stoppedAt.getTime();
    const end = doneAt.getTime();
    if (end < start) throw new RangeError('doneAt is before stoppedAt');

    const deducted = [];
    let deductedMs = 0;
    for (let day = opDate(stoppedAt); opDayStartUtc(day) < end; day = nextDate(day)) {
        const s = opDayStartUtc(day);
        if (Math.min(end, s + DAY_MS) - Math.max(start, s) <= 0) continue;
        const st = dayStatus(day, cal);
        let ms = 0;
        for (const [a, b] of st.offRanges) ms += Math.max(0, Math.min(end, s + b * 60000) - Math.max(start, s + a * 60000));
        if (ms <= 0) continue;
        deductedMs += ms;
        deducted.push({ date: day, minutes: Math.round(ms / 60000), reason: st.reason, name: st.name, ...(st.partial ? { ranges: st.offRanges } : {}) });
    }
    return { grossMin: Math.round((end - start) / 60000), netMin: Math.round((end - start - deductedMs) / 60000), deducted };
}

// body.startTime / body.endTime ('HH:mm') → { startMin, endMin } (both null = whole day) or an error.
function parseRange(body) {
    const st = body?.startTime == null || body.startTime === '' ? null : body.startTime;
    const en = body?.endTime == null || body.endTime === '' ? null : body.endTime;
    if (st == null && en == null) return { ok: true, value: { startMin: null, endMin: null } };
    if (st == null || en == null) return { ok: false, message: 'กรุณาระบุเวลาเริ่มและเวลาสิ้นสุด (หรือเว้นว่างทั้งคู่ = ทั้งวัน)' };
    return rangeOf(st, en);
}
// Clock 'HH:mm' start/end → minutes since 07:00 (B17), in that day's order 07:00 → 07:00.
function rangeOf(startText, endText) {
    const ca = parseHHmm(startText);
    const cb = parseHHmm(endText);
    if (ca == null || cb == null) return { ok: false, message: 'เวลาไม่ถูกต้อง (HH:mm)' };
    const a = clockToOp(ca, false);
    const b = clockToOp(cb, true);
    if (b <= a) return { ok: false, message: 'เวลาสิ้นสุดต้องหลังเวลาเริ่ม (วันทำงาน 07:00 → 07:00 วันถัดไป)' };
    if (a === 0 && b === DAY_MIN) return { ok: true, value: { startMin: null, endMin: null } }; // = whole day
    return { ok: true, value: { startMin: a, endMin: b } };
}

function validateHoliday(body) {
    const raw = typeof body?.date === 'string' ? body.date.trim() : '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    const date = m && realDate(+m[1], +m[2], +m[3]);
    if (!date) return { ok: false, message: 'วันที่ไม่ถูกต้อง' };
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) return { ok: false, message: 'กรุณากรอกชื่อวันหยุด' };
    if (name.length > NAME_MAX) return { ok: false, message: `ชื่อวันหยุดต้องไม่เกิน ${NAME_MAX} ตัวอักษร` };
    const range = parseRange(body);
    if (!range.ok) return range;
    return { ok: true, value: { date, name, ...range.value } };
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
    // B15: partial = { weekday: { start: 'HH:mm', end: 'HH:mm' } } → stored as JSON { weekday: [s, e] }
    const partial = {};
    for (const [k, v] of Object.entries(body.partial ?? {})) {
        const d = Number(k);
        if (!Number.isInteger(d) || d < 0 || d > 6) return { ok: false, message: 'วันในสัปดาห์ไม่ถูกต้อง' };
        if (days.includes(d)) return { ok: false, message: 'วันเดียวกันเป็นทั้งหยุดทั้งวันและครึ่งวันไม่ได้' };
        const r = rangeOf(v?.start, v?.end);
        if (!r.ok) return r;
        if (r.value.startMin == null) return { ok: false, message: 'ครึ่งวันต้องไม่ใช่ 07:00–07:00 (ใช้หยุดทั้งวันแทน)' };
        partial[d] = [r.value.startMin, r.value.endMin];
    }
    return { ok: true, value: { year, lineId, weekdays: [...new Set(days)].sort((a, b) => a - b).join(','), partial: Object.keys(partial).length ? JSON.stringify(partial) : null } };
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
    const range = parseRange(body);
    if (!range.ok) return range;
    return { ok: true, value: { lineId, date, kind: body.kind, reason, ...range.value } };
}

// An exception must change the day. base = normalDayStatus of that day; range = [s, e] or null (whole
// day). OFF: refused when the day (or the range) is already off · WORK: refused when there is no off
// time in the day (or in the range). null = fine, else the message.
function exceptionEffectError(kind, base, range = null) {
    const offRanges = base.offRanges ?? (base.off ? WHOLE : []);
    if (!range) {
        if (kind === 'OFF' && isWhole(offRanges)) return 'วันนี้เป็นวันหยุดของไลน์อยู่แล้ว';
        if (kind === 'WORK' && !offRanges.length) return 'วันนี้เป็นวันทำงานของไลน์อยู่แล้ว';
        return null;
    }
    const covered = overlapMin(offRanges, range);
    if (kind === 'OFF' && covered === range[1] - range[0]) return 'ช่วงเวลานี้เป็นเวลาหยุดของไลน์อยู่แล้ว';
    if (kind === 'WORK' && covered === 0) return 'ช่วงเวลานี้เป็นเวลาทำงานของไลน์อยู่แล้ว';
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

// Excel time cell → minutes: null = empty, undefined = present but not a time. exceljs gives a time
// as a Date on 1899-12-30 (UTC); text may be 'HH:mm'.
function parseTimeCell(v) {
    if (v == null || (typeof v === 'string' && v.trim() === '')) return null;
    if (v instanceof Date) return isValidDate(v) ? v.getUTCHours() * 60 + v.getUTCMinutes() : undefined;
    const m = parseHHmm(String(v));
    return m == null ? undefined : m;
}

// Import preview. rows = [{ row, date (raw cell), name (raw), start?, end? (raw time cells) }];
// existing = Set of dates in DB.
function parseHolidayRows(rows, existing) {
    const seen = new Map();
    return rows.map(({ row, date: rawDate, name: rawName, start, end }) => {
        const date = parseHolidayDate(rawDate);
        const name = rawName == null ? '' : String(rawName).trim();
        if (!date) return { row, date: null, name, status: 'error', message: 'วันที่ไม่ถูกต้อง' };
        const a = parseTimeCell(start);
        const b = parseTimeCell(end);
        if (a === undefined || b === undefined) return { row, date, name, status: 'error', message: 'เวลาไม่ถูกต้อง (HH:mm)' };
        const check = validateHoliday({ date, name, startTime: a == null ? null : minToHHmm(a), endTime: b == null ? null : minToHHmm(b) });
        if (!check.ok) return { row, date, name, status: 'error', message: check.message };
        if (seen.has(date)) return { row, date, name, status: 'error', message: `วันที่ซ้ำกับแถว ${seen.get(date)}` };
        seen.set(date, row);
        const { startMin, endMin } = check.value;
        return { row, date, name, startMin, endMin, status: existing.has(date) ? 'exists' : 'new' };
    });
}

module.exports = {
    localDate,
    dayStartUtc,
    opDate,
    opDayStartUtc,
    clockToOp,
    opToHHmm,
    weeklyFor,
    dayStatus,
    normalDayStatus,
    netDowntime,
    isOffAt,
    parseHHmm,
    minToHHmm,
    parseTimeCell,
    validateHoliday,
    validateWeekly,
    validateLineException,
    exceptionEffectError,
    canEditLineDay,
    parseHolidayDate,
    parseHolidayRows,
};
