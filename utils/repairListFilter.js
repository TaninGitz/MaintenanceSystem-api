// Repair list filters + Excel export rows (B9c). Pure. The list page and the export share one
// filter so "export" always means "what I'm looking at" (visibility scope is added by the caller).
const P = require('./repairPolicy');
const { bangkokDayRange } = require('./dateRange');

const EXPORT_MAX = 5000; // rows per export — narrow the filter beyond this

const posInt = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);

// query = { status: 'A,B', lineId, impact, departmentId, mine: '1', q, from, to } → Prisma AND list
function listFilter(query, actor) {
    const and = [];
    const statuses = String(query.status ?? '')
        .split(',')
        .filter((s) => P.STATUSES.includes(s));
    if (statuses.length) and.push({ status: { in: statuses } });
    const lineId = posInt(query.lineId);
    if (lineId) and.push({ lineId });
    if (P.IMPACTS.includes(query.impact)) and.push({ impact: query.impact });
    const departmentId = posInt(query.departmentId);
    if (departmentId) and.push({ departmentId });
    if (query.mine === '1') and.push({ OR: [{ reportedById: actor.id }, { assignments: { some: { userId: actor.id, leftAt: null } } }] });
    const q = String(query.q ?? '').trim();
    if (q) and.push({ OR: [{ code: { contains: q } }, { machine: { code: { contains: q } } }, { machine: { name: { contains: q } } }] });
    const range = bangkokDayRange(query.from, query.to);
    if (!range.ok) return range;
    if (range.value) and.push({ reportedAt: range.value });
    return { ok: true, value: and };
}

// ---- Excel ----
const STATUS_TH = { OPEN: 'รอรับเรื่อง', ASSIGNED: 'รับเรื่องแล้ว', IN_PROGRESS: 'กำลังซ่อม', ON_HOLD: 'รออะไหล่', DONE: 'รอยืนยัน', REWORK: 'ตีกลับ', CLOSED: 'ปิดงาน', CANCELLED: 'ยกเลิก' };
const IMPACT_TH = { LINE_STOP: 'เครื่องหยุด (Line stop)', ABNORMAL: 'เดินได้แต่ผิดปกติ', QUALITY: 'กระทบคุณภาพ', MODIFY: 'Job modify (ติดตั้ง/ดัดแปลง)' };
const PRIORITY_TH = { URGENT: 'ด่วน', HIGH: 'สูง', NORMAL: 'ปกติ' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// DD/MMM/YYYY HH:mm, Bangkok (user 2026-11-20 — the whole system shows dates this way)
function fmtDateTime(d) {
    if (!d) return '';
    const l = new Date(new Date(d).getTime() + 7 * 3600 * 1000).toISOString();
    return `${l.slice(8, 10)}/${MONTHS[Number(l.slice(5, 7)) - 1]}/${l.slice(0, 4)} ${l.slice(11, 16)}`;
}
const label = (x) => (x ? `${x.code} · ${x.name}` : '');
const minutesBetween = (a, b) => (a && b ? Math.round((new Date(b) - new Date(a)) / 60000) : '');

const EXPORT_COLUMNS = [
    { header: 'เลขใบ', key: 'code', width: 15 },
    { header: 'สถานะ', key: 'status', width: 13 },
    { header: 'ผลกระทบ', key: 'impact', width: 20 },
    { header: 'Priority', key: 'priority', width: 9 },
    { header: 'เครื่อง', key: 'machine', width: 14 },
    { header: 'ชื่อเครื่อง', key: 'machineName', width: 20 },
    { header: 'ไลน์', key: 'line', width: 16 },
    { header: 'แผนกที่แจ้ง', key: 'department', width: 20 },
    { header: 'ผู้แจ้ง', key: 'reportedBy', width: 18 },
    { header: 'อาการ', key: 'symptom', width: 22 },
    { header: 'จุดเสียจริง', key: 'actualComponent', width: 22 },
    { header: 'สาเหตุ', key: 'cause', width: 22 },
    { header: 'การแก้ไข', key: 'action', width: 22 },
    { header: 'อะไหล่ที่ใช้', key: 'partsUsed', width: 36 }, // B13b repairParts.partsText
    { header: 'เครื่องหยุด', key: 'stoppedAt', width: 18 },
    { header: 'แจ้ง', key: 'reportedAt', width: 18 },
    { header: 'รับเรื่อง', key: 'firstAssignedAt', width: 18 },
    { header: 'ซ่อมเสร็จล่าสุด', key: 'lastDoneAt', width: 18 },
    { header: 'ปิดงาน', key: 'closedAt', width: 18 },
    { header: 'Response (นาที)', key: 'responseMin', width: 14 },
    { header: 'Downtime สุทธิ (นาที)', key: 'downtimeNetMin', width: 18 },
    { header: 'ตีกลับ (ครั้ง)', key: 'reworkCount', width: 12 },
    { header: 'ช่างหลัก', key: 'primaryTech', width: 18 },
    { header: 'ผู้ช่วย', key: 'helpers', width: 24 },
    { header: 'Man-hour (นาที)', key: 'manHourMin', width: 14 },
];

function exportRow(r, manHourMin, partsUsed = '') {
    return {
        code: r.code,
        status: STATUS_TH[r.status] ?? r.status,
        impact: IMPACT_TH[r.impact] ?? r.impact,
        priority: PRIORITY_TH[r.priority] ?? r.priority,
        machine: r.machine?.code ?? '',
        machineName: r.machine?.name ?? '',
        line: label(r.line),
        department: label(r.department),
        reportedBy: r.reportedBy?.name ?? '',
        symptom: r.symptomCode?.name ?? r.symptomOther ?? '',
        actualComponent: r.actualComponent?.name ?? '',
        cause: r.causeCode?.name ?? r.causeOther ?? '',
        action: r.actionCode?.name ?? r.actionOther ?? '',
        partsUsed,
        stoppedAt: fmtDateTime(r.stoppedAt),
        reportedAt: fmtDateTime(r.reportedAt),
        firstAssignedAt: fmtDateTime(r.firstAssignedAt),
        lastDoneAt: fmtDateTime(r.lastDoneAt),
        closedAt: fmtDateTime(r.closedAt),
        responseMin: minutesBetween(r.reportedAt, r.firstAssignedAt),
        downtimeNetMin: r.downtimeNetMin ?? '',
        reworkCount: r.reworkCount,
        primaryTech: r.primaryTech?.name ?? '',
        helpers: (r.helpers ?? []).map((h) => h.name).join(', '),
        manHourMin,
    };
}

module.exports = { listFilter, exportRow, fmtDateTime, EXPORT_COLUMNS, EXPORT_MAX, STATUS_TH, IMPACT_TH, PRIORITY_TH };
