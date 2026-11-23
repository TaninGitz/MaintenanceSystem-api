// Reports / KPI (B11, spec §8.1 / §11). Pure — the controller loads rows, everything is counted here.
//
// Counting rules (user 2026-11-23):
//  - a request belongs to the period by reportedAt; CANCELLED never counts
//  - Downtime / MTTR = LINE_STOP requests that have a lastDoneAt, using the cached downtimeNetMin
//    (holidays already taken out — utils/repairDowntime); ones still stopped are counted apart
//  - Response = reportedAt → firstAssignedAt in real time, every impact; "over" = more than the
//    target, including requests nobody took yet that have already waited past it
//  - Downtime by department = the department that owns the line (not the reporter's)
//  - Pareto counts every impact; typed-in text = one "other" bucket (kept last), not coded = apart
//
// row = { status, impact, reportedAt, firstAssignedAt, lastDoneAt, downtimeNetMin,
//         machine{id,code,name}, line{id,code,name,department{id,code,name}|null},
//         actualComponent{id,name}|null, symptomCode|causeCode|actionCode{id,code,name}|null,
//         symptomOther|causeOther|actionOther }
const P = require('./repairPolicy');
const { bangkokDayRange } = require('./dateRange');
const { manMinutes } = require('./repairTeam');
const { fmtDateTime } = require('./repairListFilter');

const posInt = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);
const NOTHING = { id: -1 };
const deptWhere = (departmentId) => ({ OR: [{ departmentId }, { line: { departmentId } }] });

// Visibility (report.view.all / report.view.dept — same shape as repair scopeWhere) AND the page's filters.
function reportFilter(query, actor) {
    const and = [{ status: { not: 'CANCELLED' } }];
    const perms = actor.permissions ?? [];
    if (!perms.includes('report.view.all')) {
        and.push(perms.includes('report.view.dept') && actor.departmentId != null ? deptWhere(actor.departmentId) : NOTHING);
    }
    const lineId = posInt(query.lineId);
    if (lineId) and.push({ lineId });
    const machineId = posInt(query.machineId);
    if (machineId) and.push({ machineId });
    if (P.IMPACTS.includes(query.impact)) and.push({ impact: query.impact });
    const departmentId = posInt(query.departmentId);
    if (departmentId) and.push(deptWhere(departmentId));
    const range = bangkokDayRange(query.from, query.to);
    if (!range.ok) return range;
    if (range.value) and.push({ reportedAt: range.value });
    return { ok: true, value: and };
}

const counted = (rows) => rows.filter((r) => r.status !== 'CANCELLED');
const finishedStops = (rows) => counted(rows).filter((r) => r.impact === 'LINE_STOP' && r.lastDoneAt);
const mins = (a, b) => (new Date(b).getTime() - new Date(a).getTime()) / 60000;

function kpi(rows, now, targetMin) {
    const all = counted(rows);
    const stops = all.filter((r) => r.impact === 'LINE_STOP');
    const done = finishedStops(all);
    const downtimeMin = done.reduce((s, r) => s + (r.downtimeNetMin ?? 0), 0);
    const taken = all.filter((r) => r.firstAssignedAt).map((r) => mins(r.reportedAt, r.firstAssignedAt));
    const waitingOver = all.filter((r) => !r.firstAssignedAt && mins(r.reportedAt, now) > targetMin).length;
    return {
        total: all.length,
        lineStop: stops.length,
        lineStopDone: done.length,
        stillStopped: stops.length - done.length,
        downtimeMin,
        mttrMin: done.length ? Math.round(downtimeMin / done.length) : null,
        responded: taken.length,
        responseAvgMin: taken.length ? Math.round(taken.reduce((a, b) => a + b, 0) / taken.length) : null,
        responseOver: taken.filter((m) => m > targetMin).length + waitingOver,
        waitingOver,
        targetMin,
    };
}

// biggest Downtime first, then more stops, then code
const byDowntime = (a, b) => b.downtimeMin - a.downtimeMin || b.count - a.count || String(a.code ?? a.name ?? '').localeCompare(String(b.code ?? b.name ?? ''));

function sumGroups(rows, keyOf) {
    const map = new Map();
    for (const r of rows) {
        const g = keyOf(r);
        const cur = map.get(g.id) ?? { ...g, downtimeMin: 0, count: 0 };
        cur.downtimeMin += r.downtimeNetMin ?? 0;
        cur.count += 1;
        map.set(g.id, cur);
    }
    return [...map.values()].sort(byDowntime);
}

const pick = (x) => (x ? { id: x.id, code: x.code, name: x.name } : { id: null, code: null, name: null });
const GROUP_OF = {
    machine: (r) => pick(r.machine),
    line: (r) => pick(r.line),
    department: (r) => pick(r.line?.department),
};

function downtimeBy(rows, key) {
    return sumGroups(finishedStops(rows), GROUP_OF[key]);
}

// { [machineId]: [{ id, name, downtimeMin, count }] } — the drill down from a machine bar
function componentBreakdown(rows) {
    const byMachine = {};
    for (const r of finishedStops(rows)) (byMachine[r.machine.id] ??= []).push(r);
    const out = {};
    for (const [id, list] of Object.entries(byMachine)) {
        out[id] = sumGroups(list, (r) => (r.actualComponent ? { id: r.actualComponent.id, name: r.actualComponent.name } : { id: null, name: null }));
    }
    return out;
}

const FIELDS = { SYMPTOM: ['symptomCode', 'symptomOther'], CAUSE: ['causeCode', 'causeOther'], ACTION: ['actionCode', 'actionOther'] };
const round1 = (x) => Math.round(x * 10) / 10;

function pareto(rows, group) {
    const [codeKey, otherKey] = FIELDS[group];
    const coded = new Map();
    let other = 0;
    let unspecified = 0;
    for (const r of counted(rows)) {
        const c = r[codeKey];
        if (c) {
            const cur = coded.get(c.id) ?? { id: c.id, code: c.code, name: c.name, count: 0 };
            cur.count += 1;
            coded.set(c.id, cur);
        } else if (r[otherKey]) other += 1;
        else unspecified += 1;
    }
    const list = [...coded.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
    if (other) list.push({ id: null, code: null, name: null, other: true, count: other });
    const total = list.reduce((s, x) => s + x.count, 0);
    let cum = 0;
    const items = list.map((x) => {
        cum += x.count;
        return { ...x, pct: round1((x.count / total) * 100), cumPct: round1((cum / total) * 100) };
    });
    return { items, total, unspecified };
}

// logs = { userId, user, requestId, startedAt, endedAt } (open logs run to now — repairTeam.manMinutes)
function manHourByTech(logs, now) {
    const { byUser } = manMinutes(logs, now);
    const people = new Map();
    for (const l of logs) {
        const p = people.get(l.userId) ?? { user: l.user, jobs: new Set() };
        p.jobs.add(l.requestId);
        people.set(l.userId, p);
    }
    return [...people.entries()]
        .map(([id, p]) => ({ user: p.user, minutes: byUser[id] ?? 0, jobs: p.jobs.size }))
        .sort((a, b) => b.minutes - a.minutes || String(a.user?.employeeCode ?? '').localeCompare(String(b.user?.employeeCode ?? '')));
}

// ---- Excel (one workbook, a sheet per section) ----
const day = (s) => (s ? fmtDateTime(new Date(`${s}T00:00:00+07:00`)).slice(0, 11) : '');
const hours = (m) => round1(m / 60);
const NO_DEPT = 'ไม่ระบุแผนก';
const DT_COLUMNS = (first) => [
    { header: 'รหัส', key: 'code', width: 14 },
    { header: first, key: 'name', width: 24 },
    { header: 'จำนวนครั้ง', key: 'count', width: 12 },
    { header: 'Downtime สุทธิ (นาที)', key: 'downtimeMin', width: 20 },
    { header: 'Downtime สุทธิ (ชม.)', key: 'downtimeHr', width: 18 },
];
const PARETO_COLUMNS = [
    { header: 'รหัส', key: 'code', width: 12 },
    { header: 'ชื่อ', key: 'name', width: 28 },
    { header: 'จำนวนครั้ง', key: 'count', width: 12 },
    { header: '%', key: 'pct', width: 8 },
    { header: '% สะสม', key: 'cumPct', width: 10 },
];

function exportSheets(s) {
    const k = s.kpi;
    const range = s.range?.from || s.range?.to ? `${day(s.range.from) || '…'} – ${day(s.range.to) || '…'}` : 'ทั้งหมด';
    const kpiRows = [
        { label: 'ช่วงวันที่', value: range },
        { label: 'จำนวนใบ (ไม่รวมยกเลิก)', value: k.total },
        { label: 'ใบเครื่องหยุด (Line stop)', value: k.lineStop },
        { label: 'Line stop ที่ซ่อมเสร็จแล้ว', value: k.lineStopDone },
        { label: 'Line stop ที่ยังหยุดอยู่', value: k.stillStopped },
        { label: 'Downtime รวม (นาที)', value: k.downtimeMin },
        { label: 'Downtime รวม (ชม.)', value: hours(k.downtimeMin) },
        { label: 'MTTR (นาที)', value: k.mttrMin ?? '' },
        { label: 'Response เฉลี่ย (นาที)', value: k.responseAvgMin ?? '' },
        { label: `Response เกินเป้า ${k.targetMin} นาที (ใบ)`, value: k.responseOver },
        { label: 'ในนั้น: ยังไม่มีคนรับ (ใบ)', value: k.waitingOver },
    ];
    const dtRows = (list, fallback) => list.map((x) => ({ code: x.code ?? '', name: x.name ?? fallback, count: x.count, downtimeMin: x.downtimeMin, downtimeHr: hours(x.downtimeMin) }));
    const paretoRows = (p) => p.items.map((x) => ({ code: x.code ?? '', name: x.other ? 'อื่นๆ (พิมพ์เอง)' : x.name, count: x.count, pct: x.pct, cumPct: x.cumPct }));
    return [
        { name: 'KPI', columns: [{ header: 'ตัวชี้วัด', key: 'label', width: 34 }, { header: 'ค่า', key: 'value', width: 28 }], rows: kpiRows },
        { name: 'Downtime ตามเครื่อง', columns: DT_COLUMNS('เครื่อง'), rows: dtRows(s.downtime.machine, '') },
        { name: 'Downtime ตามไลน์', columns: DT_COLUMNS('ไลน์'), rows: dtRows(s.downtime.line, '') },
        { name: 'Downtime ตามแผนก', columns: DT_COLUMNS('แผนก'), rows: dtRows(s.downtime.department, NO_DEPT) },
        { name: 'Pareto อาการ', columns: PARETO_COLUMNS, rows: paretoRows(s.pareto.SYMPTOM) },
        { name: 'Pareto สาเหตุ', columns: PARETO_COLUMNS, rows: paretoRows(s.pareto.CAUSE) },
        { name: 'Pareto การแก้ไข', columns: PARETO_COLUMNS, rows: paretoRows(s.pareto.ACTION) },
        {
            name: 'Man-hour',
            columns: [
                { header: 'รหัสพนักงาน', key: 'employeeCode', width: 14 },
                { header: 'ช่าง', key: 'name', width: 24 },
                { header: 'จำนวนงาน', key: 'jobs', width: 12 },
                { header: 'Man-hour (นาที)', key: 'minutes', width: 16 },
                { header: 'Man-hour (ชม.)', key: 'hours', width: 14 },
            ],
            rows: s.manHour.map((m) => ({ employeeCode: m.user?.employeeCode ?? '', name: m.user?.name ?? '', jobs: m.jobs, minutes: m.minutes, hours: hours(m.minutes) })),
        },
    ];
}

module.exports = { reportFilter, kpi, downtimeBy, componentBreakdown, pareto, manHourByTech, exportSheets };
