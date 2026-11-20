const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { sendExcel, readExcelUploadRows, cellValue } = require('../utils/excelHelper');
const { dayStatus, weeklyFor, validateHoliday, validateWeekly, parseHolidayRows } = require('../utils/workCalendar');
const { loadCalendar, toDateStr, toDbDate } = require('../utils/calendarData');

// ปฏิทินวันทำงาน (B5, spec §5.4). Write = calendar.company (ADMIN); read = any signed-in user.
// Rules live in utils/workCalendar. Every write is audited — editing a past day must later
// trigger a downtimeNetMin recompute of affected repair requests (B6, RepairRequest not yet).
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const DUP_HOLIDAY = 'วันที่นี้มีวันหยุดอยู่แล้ว';
const LINE_SELECT = { select: { id: true, code: true, name: true, status: true } };

const yearOf = (raw) => {
    const y = parseInt(raw);
    return y >= 2000 && y <= 2100 ? y : null;
};
const shapeWeekly = (r) => ({ ...r, weekdays: r.weekdays === '' ? [] : r.weekdays.split(',').map(Number) });
const shapeHoliday = (h) => ({ ...h, date: toDateStr(h.date) });
const yearHolidays = (year) =>
    prisma.companyHoliday.findMany({
        where: { status: 'use', date: { gte: toDbDate(`${year}-01-01`), lte: toDbDate(`${year}-12-31`) } },
        orderBy: { date: 'asc' },
    });

module.exports = {
    // ?year=&month=(1-12)&lineId= → status of every day + whether weekly off is set that year.
    month: async (req, res) => {
        try {
            const year = yearOf(req.query.year);
            const month = parseInt(req.query.month);
            if (!year || !(month >= 1 && month <= 12)) return res.status(400).send({ message: 'เดือน/ปีไม่ถูกต้อง' });
            const lineId = parseInt(req.query.lineId) || null;

            const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
            const mm = String(month).padStart(2, '0');
            const from = `${year}-${mm}-01`;
            const cal = await loadCalendar(prisma, { lineId, from, to: `${year}-${mm}-${last}` });
            const days = [];
            for (let d = 1; d <= last; d++) {
                const date = `${year}-${mm}-${String(d).padStart(2, '0')}`;
                days.push({ date, ...dayStatus(date, cal) });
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
            const { year, lineId, weekdays } = input.value;
            if (lineId && !(await prisma.line.findFirst({ where: { id: lineId, status: 'use' }, select: { id: true } }))) {
                return res.status(400).send({ message: 'ไม่พบไลน์ หรือถูกลบไปแล้ว' });
            }

            await prisma.$transaction(async (tx) => {
                const before = await tx.weeklyOffDay.findFirst({ where: { year, lineId } });
                if (before) {
                    const after = await tx.weeklyOffDay.update({ where: { id: before.id }, data: { weekdays } });
                    await logAudit(tx, { entityType: 'WeeklyOffDay', entityId: before.id, action: 'update', actorId: req.user?.sub, before, after });
                } else {
                    const created = await tx.weeklyOffDay.create({ data: { year, lineId, weekdays } });
                    await logAudit(tx, { entityType: 'WeeklyOffDay', entityId: created.id, action: 'create', actorId: req.user?.sub, after: created });
                }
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
                    const created = await tx.weeklyOffDay.create({ data: { year: toYear, lineId: r.lineId, weekdays: r.weekdays } });
                    await logAudit(tx, { entityType: 'WeeklyOffDay', entityId: created.id, action: 'create', actorId: req.user?.sub, after: { ...created, copiedFrom: fromYear } });
                }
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
            const created = await prisma.companyHoliday.create({ data: { date: toDbDate(input.value.date), name: input.value.name } });
            await logAudit(prisma, { entityType: 'CompanyHoliday', entityId: created.id, action: 'create', actorId: req.user?.sub, after: shapeHoliday(created) });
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
            const result = await prisma.companyHoliday.updateMany({
                where: { id, status: 'use', ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
                data: { date: toDbDate(input.value.date), name: input.value.name },
            });
            if (result.count === 0) return res.status(409).send({ message: STALE });
            const after = await prisma.companyHoliday.findUnique({ where: { id } });
            await logAudit(prisma, { entityType: 'CompanyHoliday', entityId: id, action: 'update', actorId: req.user?.sub, before: shapeHoliday(before), after: shapeHoliday(after) });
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
            const result = await prisma.companyHoliday.updateMany({ where: { id, status: 'use' }, data: { status: 'delete' } });
            if (result.count === 0) return res.status(404).send({ message: 'ไม่พบวันหยุดนี้ หรือถูกลบไปแล้ว' });
            await logAudit(prisma, { entityType: 'CompanyHoliday', entityId: id, action: 'delete', actorId: req.user?.sub, changes: { date: toDateStr(row.date), name: row.name, status: { from: 'use', to: 'delete' } } });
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
            ];
            return sendExcel(res, `holidays_${year}`, columns, rows.map((h) => ({ date: toDateStr(h.date), name: h.name })));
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
                .map((values, i) => ({ row: i + 2, date: cellValue(values[1]), name: cellValue(values[2]) }))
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
                    const created = await tx.companyHoliday.create({ data: { date: toDbDate(r.date), name: r.name } });
                    await logAudit(tx, { entityType: 'CompanyHoliday', entityId: created.id, action: 'create', actorId: req.user?.sub, after: { ...shapeHoliday(created), source: 'import' } });
                }
            });
            return res.send({ created: fresh.length, updated: 0, skipped: rows.length - fresh.length });
        } catch (e) {
            if (e.code === 'P2002') return res.status(409).send({ message: 'มีการเพิ่มวันหยุดซ้ำระหว่างนำเข้า กรุณาลองใหม่' });
            return res.status(500).send({ message: e.message });
        }
    },
};
