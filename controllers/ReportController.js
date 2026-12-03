const prisma = require('../utils/prismaClient');
const P = require('../utils/repairPolicy');
const settings = require('../utils/settings');
const { reportFilter, kpi, downtimeBy, componentBreakdown, pareto, manHourByTech, exportSheets, mtbfPeriod, machineScope, mtbf, repeatFailures, componentAccuracy, backlog } = require('../utils/repairReport');
const { loadCalendar } = require('../utils/calendarData');
const { opDate, netDowntime } = require('../utils/workCalendar'); // B17: days run 07:00 → 07:00
const { sendExcelWorkbook } = require('../utils/excelHelper');
const { partsUsage, partsWaiting, partsSheets } = require('../utils/partsReport');

// รายงาน / KPI (B11, spec §11). Counting lives in utils/repairReport; this only loads rows.
// Routes are guarded by report.view.dept | report.view.all — the scope itself is in reportFilter.
const REPORT_MAX = 20000; // requests per report — narrow the period beyond this

const actorOf = (req) => ({ id: req.user.sub, departmentId: req.user.departmentId ?? null, departmentIds: req.user.departmentIds, permissions: req.user.permissions ?? [] }); // B25 departmentIds
const SLIM = { select: { id: true, code: true, name: true } };
// B11-later: the component with its parent chain (tree ≤ 3 levels) for "parent › child" paths
const COMP_TREE = { select: { id: true, name: true, parentId: true, parent: { select: { id: true, name: true, parentId: true, parent: { select: { id: true, name: true } } } } } };
const ROW_SELECT = {
    id: true,
    code: true,
    status: true,
    impact: true,
    reportedAt: true,
    firstAssignedAt: true,
    lastDoneAt: true,
    downtimeNetMin: true,
    symptomOther: true,
    causeOther: true,
    actionOther: true,
    machine: SLIM,
    line: { select: { id: true, code: true, name: true, department: SLIM } },
    actualComponent: COMP_TREE,
    reportedComponent: COMP_TREE,
    symptomCode: SLIM,
    causeCode: SLIM,
    actionCode: SLIM,
    // B13c parts report: used + waited-for lines, and the status logs that time each hold round
    parts: { select: { kind: true, statusLogId: true, sparePartId: true, partOther: true, unitOther: true, qty: true, sparePart: { select: { id: true, code: true, name: true, unit: true } } } },
    statusLogs: { select: { id: true, toStatus: true, at: true } },
};

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

async function buildSummary(req) {
    const actor = actorOf(req);
    const f = reportFilter(req.query, actor);
    if (!f.ok) throw new HttpError(400, f.message);
    const where = { AND: f.value };
    const total = await prisma.repairRequest.count({ where });
    if (total > REPORT_MAX) throw new HttpError(400, `ข้อมูล ${total} ใบ เกิน ${REPORT_MAX} ใบ — กรุณาเลือกช่วงวันที่ให้แคบลง`);
    const now = new Date();
    const S = await settings.load(); // B12d: report uses the current values (user 2026-11-30)
    // logs through the relation (not `requestId IN (...)` — SQL Server caps parameters at 2100)
    const [rows, logs] = await Promise.all([
        prisma.repairRequest.findMany({ where, select: ROW_SELECT }),
        prisma.workLog.findMany({
            where: { request: where },
            select: { requestId: true, userId: true, startedAt: true, endedAt: true, user: { select: { id: true, name: true, employeeCode: true } } },
        }),
    ]);
    return {
        range: { from: req.query.from || null, to: req.query.to || null },
        generatedAt: now,
        kpi: kpi(rows, now, S.RESPONSE_TARGET_MIN),
        downtime: { machine: downtimeBy(rows, 'machine'), line: downtimeBy(rows, 'line'), department: downtimeBy(rows, 'department') },
        components: componentBreakdown(rows),
        pareto: { SYMPTOM: pareto(rows, 'SYMPTOM'), CAUSE: pareto(rows, 'CAUSE'), ACTION: pareto(rows, 'ACTION') },
        manHour: manHourByTech(logs, now),
        mtbf: await buildMtbf(req, actor, rows, now),
        repeat: { minCount: S.REPEAT_FAILURE_MIN, groups: repeatFailures(rows, S.REPEAT_FAILURE_MIN) },
        accuracy: componentAccuracy(rows),
        parts: { used: partsUsage(rows), waiting: partsWaiting(rows, now) },
        backlog: await buildBacklog(req, actor, now),
    };
}

// MTBF (B11-later): machines in scope + planned working minutes per line from its calendar.
async function buildMtbf(req, actor, rows, now) {
    const period = mtbfPeriod(req.query, now);
    if (!period.ok) return { available: false, reason: period.reason };
    const machines = await prisma.machine.findMany({ where: machineScope(req.query, actor), select: { id: true, code: true, name: true, line: { select: { id: true, code: true, name: true } } } });
    const lineIds = new Set([...machines.map((m) => m.line?.id), ...rows.map((r) => r.line?.id)].filter((x) => x != null));
    const from = opDate(period.start);
    const to = opDate(new Date(period.end.getTime() - 1));
    const plannedByLine = {};
    for (const lineId of lineIds) {
        const cal = await loadCalendar(prisma, { lineId, from, to });
        plannedByLine[lineId] = netDowntime(period.start, period.end, cal).netMin;
    }
    return { available: true, start: period.start, end: period.end, ...mtbf(machines, rows, plannedByLine) };
}

// Backlog (B11-later): open requests right now — scope + filters, NOT the date range.
async function buildBacklog(req, actor, now) {
    const f = reportFilter({ ...req.query, from: '', to: '' }, actor);
    const open = await prisma.repairRequest.findMany({
        where: { AND: [...f.value, { status: { in: P.ACTIVE_STATUSES } }] },
        select: {
            id: true, code: true, status: true, impact: true, reportedAt: true,
            machine: SLIM, line: { select: { id: true, code: true, name: true } },
            statusLogs: { orderBy: { id: 'desc' }, take: 1, select: { at: true } },
        },
    });
    return { asOf: now, ...backlog(open.map(({ statusLogs, ...r }) => ({ ...r, statusSince: statusLogs[0]?.at ?? null })), now) };
}

function fail(res, e) {
    if (e instanceof HttpError) return res.status(e.status).send({ message: e.message });
    return res.status(500).send({ message: e.message });
}

module.exports = {
    // ?from&to (reportedAt, Bangkok days) &departmentId &lineId &machineId &impact
    summary: async (req, res) => {
        try {
            return res.send({ result: await buildSummary(req) });
        } catch (e) {
            return fail(res, e);
        }
    },

    // same filters → .xlsx, one sheet per section
    export: async (req, res) => {
        try {
            const s = await buildSummary(req);
            return await sendExcelWorkbook(res, 'repair_report', [...exportSheets(s), ...partsSheets(s.parts)]);
        } catch (e) {
            return fail(res, e);
        }
    },
};
