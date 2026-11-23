const prisma = require('../utils/prismaClient');
const P = require('../utils/repairPolicy');
const { reportFilter, kpi, downtimeBy, componentBreakdown, pareto, manHourByTech, exportSheets } = require('../utils/repairReport');
const { sendExcelWorkbook } = require('../utils/excelHelper');

// รายงาน / KPI (B11, spec §11). Counting lives in utils/repairReport; this only loads rows.
// Routes are guarded by report.view.dept | report.view.all — the scope itself is in reportFilter.
const REPORT_MAX = 20000; // requests per report — narrow the period beyond this

const actorOf = (req) => ({ id: req.user.sub, departmentId: req.user.departmentId ?? null, permissions: req.user.permissions ?? [] });
const SLIM = { select: { id: true, code: true, name: true } };
const ROW_SELECT = {
    id: true,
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
    actualComponent: { select: { id: true, name: true } },
    symptomCode: SLIM,
    causeCode: SLIM,
    actionCode: SLIM,
};

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

async function buildSummary(req) {
    const f = reportFilter(req.query, actorOf(req));
    if (!f.ok) throw new HttpError(400, f.message);
    const where = { AND: f.value };
    const total = await prisma.repairRequest.count({ where });
    if (total > REPORT_MAX) throw new HttpError(400, `ข้อมูล ${total} ใบ เกิน ${REPORT_MAX} ใบ — กรุณาเลือกช่วงวันที่ให้แคบลง`);
    const now = new Date();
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
        kpi: kpi(rows, now, P.RESPONSE_TARGET_MIN),
        downtime: { machine: downtimeBy(rows, 'machine'), line: downtimeBy(rows, 'line'), department: downtimeBy(rows, 'department') },
        components: componentBreakdown(rows),
        pareto: { SYMPTOM: pareto(rows, 'SYMPTOM'), CAUSE: pareto(rows, 'CAUSE'), ACTION: pareto(rows, 'ACTION') },
        manHour: manHourByTech(logs, now),
    };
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
            return await sendExcelWorkbook(res, 'repair_report', exportSheets(await buildSummary(req)));
        } catch (e) {
            return fail(res, e);
        }
    },
};
