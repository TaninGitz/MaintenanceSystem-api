const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { sendExcel, readExcelUploadRows, cellValue } = require('../utils/excelHelper');
const {
    opDate,
    dayStatus,
    normalDayStatus,
    weeklyFor,
    validateHoliday,
    validateWeekly,
    validateLineException,
    exceptionEffectError,
    canEditLineDay,
    parseHolidayRows,
    opToHHmm,
} = require('../utils/workCalendar');
const { loadCalendar, toDateStr, toDbDate } = require('../utils/calendarData');
const { recomputeRange } = require('../utils/repairDowntime');

// ปฏิทินวันทำงาน (B5, spec §5.4). Write = calendar.company (ADMIN); read = any signed-in user.
// Line exceptions (B5b) = calendar.line, narrowed per day by workCalendar.canEditLineDay.
// Rules live in utils/workCalendar. Every write is audited AND, in the same transaction,
// recomputes downtimeNetMin of repair requests whose span touches the changed days (B6).
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const DUP_HOLIDAY = 'วันที่นี้มีวันหยุดอยู่แล้ว';
const LINE_SELECT = { select: { id: true, code: true, name: true, status: true } };

const yearOf = (raw) => {
    const y = parseInt(raw);
    return y >= 2000 && y <= 2100 ? y : null;
};
// B15: partial = { weekday: [startMin, endMin] } (stored as JSON)
const shapeWeekly = (r) => ({ ...r, weekdays: r.weekdays === '' ? [] : r.weekdays.split(',').map(Number), partial: r.partial ? JSON.parse(r.partial) : {} });
const shapeHoliday = (h) => ({ ...h, date: toDateStr(h.date) });
const yearRange = (year, actorId, reason) => ({ from: `${year}-01-01`, to: `${year}-12-31`, actorId, reason });
const shapeException = (e) => ({ lineId: e.lineId, date: toDateStr(e.date), kind: e.kind, reason: e.reason, startMin: e.startMin ?? null, endMin: e.endMin ?? null });

// null when the user may edit that line's day, else { status, message }.
async function lineEditGuard(user, lineId, date) {
    const line = await prisma.line.findFirst({ where: { id: lineId, status: 'use' }, select: { id: true } });
    if (!line) return { status: 400, message: 'ไม่พบไลน์ หรือถูกลบไปแล้ว' };
    if (!canEditLineDay(user, date, opDate(new Date()))) {
        return { status: 403, message: 'วันที่ผ่านมาแล้ว แก้ได้เฉพาะผู้ดูแลระบบ' };
    }
    return null;
}
const yearHolidays = (year) =>
    prisma.companyHoliday.findMany({
        where: { status: 'use', date: { gte: toDbDate(`${year}-01-01`), lte: toDbDate(`${year}-12-31`) } },
        orderBy: { date: 'asc' },
    });

module.exports = {
    // ?year=&month=(1-12)&lineId= → status of every day + whether weekly off is set that year.
    // With a lineId each day also says whether this user may set its line exception (canEdit) —
    // the UI only shows what the server decides.
    month: async (req, res) => {
        try {
            const year = yearOf(req.query.year);
            const month = parseInt(req.query.month);
            if (!year || !(month >= 1 && month <= 12)) return res.status(400).send({ message: 'เดือน/ปีไม่ถูกต้อง' });
            const lineId = parseInt(req.query.lineId) || null;

            const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
            const mm = String(month).padStart(2, '0');
            const from = `${year}-${mm}-01`;
            const [cal, line] = await Promise.all([
                loadCalendar(prisma, { lineId, from, to: `${year}-${mm}-${last}` }),
                lineId ? prisma.line.findFirst({ where: { id: lineId, status: 'use' }, select: { id: true } }) : null,
            ]);
            const today = opDate(new Date()); // B17: before 07:00 is still yesterday
            const days = [];
            for (let d = 1; d <= last; d++) {
                const date = `${year}-${mm}-${String(d).padStart(2, '0')}`;
                const day = { date, ...dayStatus(date, cal) };
                const ex = cal.exceptions[date];
                if (ex) day.exception = { kind: ex.kind, reason: ex.reason, startMin: ex.range?.[0] ?? null, endMin: ex.range?.[1] ?? null }; // B15
                if (lineId) day.canEdit = !!line && canEditLineDay(req.user, date, today);
                days.push(day);
            }
            return res.send({ result: { year, month, lineId, weeklySet: weeklyFor(cal.weekly, lineId, year) !== null, days } });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // ---- weekly off -----------------------------------------------------------
    weeklyList: async (req, res) => {
        try {
            const year = yearOf(req.query.year);
            if (!year) return res.status(400).send({ message: 'ปีไม่ถูกต้อง' });
            const rows = await prisma.weeklyOffDay.findMany({ where: { year }, include: { line: LINE_SELECT }, orderBy: { id: 'asc' } });
            return res.send({ results: rows.map(shapeWeekly) });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // body { year, lineId|null, weekdays: [0..6] } — creates or replaces that (year, line) row.
    weeklySave: async (req, res) => {
        try {
            const input = validateWeekly(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { year, lineId, weekdays, partial } = input.value;
            if (lineId && !(await prisma.line.findFirst({ where: { id: lineId, status: 'use' }, select: { id: true } }))) {
                return res.status(400).send({ message: 'ไม่พบไลน์ หรือถูกลบไปแล้ว' });
            }

            await prisma.$transaction(async (tx) => {
                const before = await tx.weeklyOffDay.findFirst({ where: { year, lineId } });
                if (before) {
                    const after = await tx.weeklyOffDay.update({ where: { id: before.id }, data: { weekdays, partial } });
                    await logAudit(tx, { entityType: 'WeeklyOffDay', entityId: before.id, action: 'update', actorId: req.user?.sub, before, after });
                } else {
                    const created = await tx.weeklyOffDay.create({ data: { year, lineId, weekdays, partial } });
                    await logAudit(tx, { entityType: 'WeeklyOffDay', entityId: created.id, action: 'create', actorId: req.user?.sub, after: created });
                }
                await recomputeRange(tx, yearRange(year, req.user?.sub, `วันหยุดประจำสัปดาห์ปี ${year}`));
            });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(409).send({ message: STALE }); // two admins created the same row at once
            return res.status(500).send({ message: e.message });
        }
    },

    // Remove a line's own setting → the line follows the factory default again.
    weeklyRemove: async (req, res) => {
        try {
            const id = parseInt(req.params.id);
            const row = await prisma.weeklyOffDay.findUnique({ where: { id } });
            if (!row) return res.status(404).send({ message: 'ไม่พบรายการ หรือถูกลบไปแล้ว' });
            if (row.lineId == null) return res.status(400).send({ message: 'ค่าเริ่มต้นของโรงงานลบไม่ได้ (ตั้งเป็นไม่มีวันหยุดได้)' });
            await prisma.$transaction(async (tx) => {
                await tx.weeklyOffDay.delete({ where: { id } });
                await logAudit(tx, { entityType: 'WeeklyOffDay', entityId: id, action: 'delete', actorId: req.user?.sub, changes: { year: row.year, lineId: row.lineId, weekdays: { from: row.weekdays, to: null } } });
                await recomputeRange(tx, yearRange(row.year, req.user?.sub, `วันหยุดประจำสัปดาห์ปี ${row.year}`));
            });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2025') return res.status(404).send({ message: 'ไม่พบรายการ หรือถูกลบไปแล้ว' });
            return res.status(500).send({ message: e.message });
        }
    },

    // body { fromYear, toYear } — only into a year with no weekly settings yet. Lines that
    // were deleted since are skipped.
    weeklyCopy: async (req, res) => {
        try {
            const fromYear = yearOf(req.body.fromYear);
            const toYear = yearOf(req.body.toYear);
            if (!fromYear || !toYear || fromYear === toYear) return res.status(400).send({ message: 'ปีไม่ถูกต้อง' });

            const copied = await prisma.$transaction(async (tx) => {
                if (await tx.weeklyOffDay.count({ where: { year: toYear } })) return null;
                const src = await tx.weeklyOffDay.findMany({ where: { year: fromYear, OR: [{ lineId: null }, { line: { status: 'use' } }] } });
                for (const r of src) {
                    const created = await tx.weeklyOffDay.create({ data: { year: toYear, lineId: r.lineId, weekdays: r.weekdays, partial: r.partial } });
                    await logAudit(tx, { entityType: 'WeeklyOffDay', entityId: created.id, action: 'create', actorId: req.user?.sub, after: { ...created, copiedFrom: fromYear } });
                }
                if (src.length) await recomputeRange(tx, yearRange(toYear, req.user?.sub, `คัดลอกวันหยุดประจำสัปดาห์ไปปี ${toYear}`));
                return src.length;
            });
            if (copied === null) return res.status(400).send({ message: `ปี ${toYear} ตั้งวันหยุดประจำสัปดาห์ไว้แล้ว` });
            if (copied === 0) return res.status(400).send({ message: `ปี ${fromYear} ยังไม่ได้ตั้งวันหยุดประจำสัปดาห์` });
            return res.send({ message: 'success', result: { copied } });
        } catch (e) {
            if (e.code === 'P2002') return res.status(409).send({ message: STALE });
            return res.status(500).send({ message: e.message });
        }
    },

    // ---- company holidays -----------------------------------------------------
    holidayList: async (req, res) => {
        try {
            const year = yearOf(req.query.year);
            if (!year) return res.status(400).send({ message: 'ปีไม่ถูกต้อง' });
            return res.send({ results: (await yearHolidays(year)).map(shapeHoliday) });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    holidayCreate: async (req, res) => {
        try {
            const input = validateHoliday(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { date, name, startMin, endMin } = input.value;
            const created = await prisma.$transaction(async (tx) => {
                const c = await tx.companyHoliday.create({ data: { date: toDbDate(date), name, startMin, endMin } });
                await logAudit(tx, { entityType: 'CompanyHoliday', entityId: c.id, action: 'create', actorId: req.user?.sub, after: shapeHoliday(c) });
                await recomputeRange(tx, { from: date, to: date, actorId: req.user?.sub, reason: `เพิ่มวันหยุด ${date}` });
                return c;
            });
            return res.send({ message: 'success', result: { id: created.id } });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUP_HOLIDAY });
            return res.status(500).send({ message: e.message });
        }
    },

    holidayUpdate: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            if (!id) return res.status(400).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const input = validateHoliday(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { updatedAt } = req.body;

            const before = await prisma.companyHoliday.findFirst({ where: { id, status: 'use' } });
            const ok = await prisma.$transaction(async (tx) => {
                const result = await tx.companyHoliday.updateMany({
                    where: { id, status: 'use', ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
                    data: { date: toDbDate(input.value.date), name: input.value.name, startMin: input.value.startMin, endMin: input.value.endMin },
                });
                if (result.count === 0) return false;
                const after = await tx.companyHoliday.findUnique({ where: { id } });
                await logAudit(tx, { entityType: 'CompanyHoliday', entityId: id, action: 'update', actorId: req.user?.sub, before: shapeHoliday(before), after: shapeHoliday(after) });
                // both the old and the new day changed status
                for (const d of new Set([toDateStr(before.date), input.value.date])) {
                    await recomputeRange(tx, { from: d, to: d, actorId: req.user?.sub, reason: `แก้วันหยุด ${d}` });
                }
                return true;
            });
            if (!ok) return res.status(409).send({ message: STALE });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUP_HOLIDAY });
            return res.status(500).send({ message: e.message });
        }
    },

    holidayRemove: async (req, res) => {
        try {
            const id = parseInt(req.params.id);
            const row = await prisma.companyHoliday.findFirst({ where: { id, status: 'use' } });
            const ok = await prisma.$transaction(async (tx) => {
                const result = await tx.companyHoliday.updateMany({ where: { id, status: 'use' }, data: { status: 'delete' } });
                if (result.count === 0) return false;
                const d = toDateStr(row.date);
                await logAudit(tx, { entityType: 'CompanyHoliday', entityId: id, action: 'delete', actorId: req.user?.sub, changes: { date: d, name: row.name, status: { from: 'use', to: 'delete' } } });
                await recomputeRange(tx, { from: d, to: d, actorId: req.user?.sub, reason: `ลบวันหยุด ${d}` });
                return true;
            });
            if (!ok) return res.status(404).send({ message: 'ไม่พบวันหยุดนี้ หรือถูกลบไปแล้ว' });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // ?year= → the year's holidays; an empty year downloads as an import template.
    holidayExport: async (req, res) => {
        try {
            const year = yearOf(req.query.year);
            if (!year) return res.status(400).send({ message: 'ปีไม่ถูกต้อง' });
            const rows = await yearHolidays(year);
            const columns = [
                { header: 'วันที่ (YYYY-MM-DD หรือ D/M/YYYY)', key: 'date', width: 32 },
                { header: 'ชื่อวันหยุด', key: 'name', width: 40 },
                { header: 'เวลาเริ่ม (ว่าง = ทั้งวัน)', key: 'start', width: 22 }, // B15
                { header: 'เวลาสิ้นสุด', key: 'end', width: 14 },
            ];
            const hhmm = (m, isEnd) => (m == null ? '' : opToHHmm(m, isEnd)); // B17: clock text
            return sendExcel(res, `holidays_${year}`, columns, rows.map((h) => ({ date: toDateStr(h.date), name: h.name, start: hhmm(h.startMin, false), end: hhmm(h.endMin, true) })));
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // multipart field "file" (shared/excel-io contract). ?dryRun=1 → preview rows only.
    // Commit is all-or-nothing: any error row → 400 { errors }; existing dates are skipped.
    holidayImport: async (req, res) => {
        try {
            const file = req.files?.file;
            if (!file) return res.status(400).send({ message: 'กรุณาเลือกไฟล์ Excel' });
            let raw;
            try {
                raw = await readExcelUploadRows(file);
            } catch {
                return res.status(400).send({ message: 'อ่านไฟล์ไม่ได้ (รองรับเฉพาะ .xlsx)' });
            }
            const input = raw
                .map((values, i) => ({ row: i + 2, date: cellValue(values[1]), name: cellValue(values[2]), start: cellValue(values[3]), end: cellValue(values[4]) })) // B15 C/D = times
                .filter((r) => r.date != null || (r.name != null && String(r.name).trim() !== ''));
            if (!input.length) return res.status(400).send({ message: 'ไม่พบข้อมูลในไฟล์' });

            const existing = await prisma.companyHoliday.findMany({ where: { status: 'use' }, select: { date: true } });
            const rows = parseHolidayRows(input, new Set(existing.map((h) => toDateStr(h.date))));
            if (req.query.dryRun === '1') return res.send({ rows });

            const errors = rows.filter((r) => r.status === 'error').map((r) => ({ row: r.row, message: r.message }));
            if (errors.length) return res.status(400).send({ message: 'ข้อมูลในไฟล์ไม่ถูกต้อง', errors });
            const fresh = rows.filter((r) => r.status === 'new');

            await prisma.$transaction(async (tx) => {
                for (const r of fresh) {
                    const created = await tx.companyHoliday.create({ data: { date: toDbDate(r.date), name: r.name, startMin: r.startMin, endMin: r.endMin } });
                    await logAudit(tx, { entityType: 'CompanyHoliday', entityId: created.id, action: 'create', actorId: req.user?.sub, after: { ...shapeHoliday(created), source: 'import' } });
                }
                if (fresh.length) {
                    const dates = fresh.map((r) => r.date).sort();
                    await recomputeRange(tx, { from: dates[0], to: dates[dates.length - 1], actorId: req.user?.sub, reason: 'นำเข้าวันหยุด' });
                }
            });
            return res.send({ created: fresh.length, updated: 0, skipped: rows.length - fresh.length });
        } catch (e) {
            if (e.code === 'P2002') return res.status(409).send({ message: 'มีการเพิ่มวันหยุดซ้ำระหว่างนำเข้า กรุณาลองใหม่' });
            return res.status(500).send({ message: e.message });
        }
    },
    // ---- line exceptions (B5b) ------------------------------------------------
    // body { lineId, date, kind: OFF|WORK, reason } — sets (creates or replaces) that day's
    // exception. Rejected when it would not change the day (OFF on an off day, WORK on a work day).
    lineExceptionSave: async (req, res) => {
        try {
            const input = validateLineException(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { lineId, date, kind, reason, startMin, endMin } = input.value;
            const range = startMin != null ? [startMin, endMin] : null; // B15
            const guard = await lineEditGuard(req.user, lineId, date);
            if (guard) return res.status(guard.status).send({ message: guard.message });

            const error = await prisma.$transaction(async (tx) => {
                const base = normalDayStatus(date, await loadCalendar(tx, { lineId, from: date, to: date }));
                const effect = exceptionEffectError(kind, base, range);
                if (effect) return { status: 400, message: effect };

                const before = await tx.lineCalendarException.findFirst({ where: { lineId, date: toDbDate(date), status: 'use' } });
                if (before) {
                    if (before.kind === kind && before.reason === reason && before.startMin === startMin && before.endMin === endMin) return null; // nothing to change
                    const result = await tx.lineCalendarException.updateMany({ where: { id: before.id, status: 'use' }, data: { kind, reason, startMin, endMin } });
                    if (result.count === 0) return { status: 409, message: STALE }; // removed meanwhile
                    const after = await tx.lineCalendarException.findUnique({ where: { id: before.id } });
                    await logAudit(tx, { entityType: 'LineCalendarException', entityId: before.id, action: 'update', actorId: req.user?.sub, before: shapeException(before), after: shapeException(after) });
                } else {
                    const c = await tx.lineCalendarException.create({ data: { lineId, date: toDbDate(date), kind, reason, startMin, endMin } });
                    await logAudit(tx, { entityType: 'LineCalendarException', entityId: c.id, action: 'create', actorId: req.user?.sub, after: shapeException(c) });
                }
                await recomputeRange(tx, { from: date, to: date, lineId, actorId: req.user?.sub, reason: `ข้อยกเว้นไลน์ ${date}` });
                return null;
            });
            if (error) return res.status(error.status).send({ message: error.message });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(409).send({ message: STALE }); // two people created the same day at once
            return res.status(500).send({ message: e.message });
        }
    },

    // ?lineId=&date= — back to the normal calendar (soft delete).
    lineExceptionRemove: async (req, res) => {
        try {
            // reuse validateLineException's lineId/date checks (kind/reason are placeholders)
            const input = validateLineException({ lineId: req.query.lineId, date: req.query.date, kind: 'OFF', reason: '-' });
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { lineId, date } = input.value;
            const guard = await lineEditGuard(req.user, lineId, date);
            if (guard) return res.status(guard.status).send({ message: guard.message });

            const ok = await prisma.$transaction(async (tx) => {
                const row = await tx.lineCalendarException.findFirst({ where: { lineId, date: toDbDate(date), status: 'use' } });
                if (!row) return false;
                const result = await tx.lineCalendarException.updateMany({ where: { id: row.id, status: 'use' }, data: { status: 'delete' } });
                if (result.count === 0) return false;
                await logAudit(tx, { entityType: 'LineCalendarException', entityId: row.id, action: 'delete', actorId: req.user?.sub, changes: { ...shapeException(row), status: { from: 'use', to: 'delete' } } });
                await recomputeRange(tx, { from: date, to: date, lineId, actorId: req.user?.sub, reason: `ลบข้อยกเว้นไลน์ ${date}` });
                return true;
            });
            if (!ok) return res.status(404).send({ message: 'ไม่พบข้อยกเว้นของวันนี้ หรือถูกลบไปแล้ว' });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
