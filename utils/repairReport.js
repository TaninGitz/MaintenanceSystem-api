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
const { fmtDateTime, STATUS_TH } = require('./repairListFilter');
const { localDate } = require('./workCalendar');
const { actorDeptIds, deptFilter } = require('./userDepartments');

const posInt = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);
const NOTHING = { id: -1 };
const deptWhere = (departmentId) => ({ OR: [{ departmentId }, { line: { departmentId } }] });

// Visibility (report.view.all / report.view.dept — same shape as repair scopeWhere) AND the page's filters.
function reportFilter(query, actor) {
    const and = [{ status: { not: 'CANCELLED' } }];
    const perms = actor.permissions ?? [];
    if (!perms.includes('report.view.all')) {
        const mine = actorDeptIds(actor); // B25: home + looked-after departments
        and.push(perms.includes('report.view.dept') && mine.length ? deptWhere(deptFilter(mine)) : NOTHING);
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

// ---- B11-later (user 2026-11-24) ----

// MTBF period: both dates required (Bangkok days), the end capped at now; only for Line stop.
// query = the report query → { ok, start, end } | { ok: false, reason: NEED_RANGE | IMPACT | FUTURE }
function mtbfPeriod(query, now) {
    if (P.IMPACTS.includes(query.impact) && query.impact !== 'LINE_STOP') return { ok: false, reason: 'IMPACT' };
    if (!query.from || !query.to) return { ok: false, reason: 'NEED_RANGE' };
    const range = bangkokDayRange(query.from, query.to);
    if (!range.ok) return { ok: false, reason: 'NEED_RANGE' };
    const start = range.value.gte;
    const end = range.value.lt > now ? now : range.value.lt;
    if (end <= start) return { ok: false, reason: 'FUTURE' };
    return { ok: true, start, end };
}

// Machines MTBF covers: active machines in the report's scope + filters (department = line owner).
function machineScope(query, actor) {
    const and = [{ status: 'use' }];
    const perms = actor.permissions ?? [];
    if (!perms.includes('report.view.all')) {
        const mine = actorDeptIds(actor);
        and.push(perms.includes('report.view.dept') && mine.length ? { line: { departmentId: deptFilter(mine) } } : NOTHING);
    }
    const lineId = posInt(query.lineId);
    if (lineId) and.push({ lineId });
    const machineId = posInt(query.machineId);
    if (machineId) and.push({ id: machineId });
    const departmentId = posInt(query.departmentId);
    if (departmentId) and.push({ line: { departmentId } });
    return { AND: and };
}

// spec §8.1: (planned working time − net downtime) ÷ failures. Failure = a Line stop (not cancelled);
// downtime = downtimeNetMin of the finished ones (same as MTTR). Every machine in scope counts, also
// ones that never failed; a machine outside the list that failed in scope (inactive now) is added.
// machines = [{ id, code, name, line{id,...} }] · plannedByLine = { [lineId]: working minutes }
function mtbf(machines, rows, plannedByLine) {
    const per = new Map();
    const add = (m, line) => {
        if (!per.has(m.id)) per.set(m.id, { id: m.id, code: m.code, name: m.name, line: line ? { id: line.id, code: line.code, name: line.name } : null, plannedMin: plannedByLine[line?.id] ?? 0, failures: 0, downtimeMin: 0 });
        return per.get(m.id);
    };
    for (const m of machines) add(m, m.line);
    for (const r of counted(rows)) {
        if (r.impact !== 'LINE_STOP') continue;
        const m = add(r.machine, r.line);
        m.failures += 1;
        if (r.lastDoneAt) m.downtimeMin += r.downtimeNetMin ?? 0;
    }
    const byMachine = [...per.values()].map((m) => ({ ...m, mtbfMin: m.failures ? Math.round(Math.max(0, m.plannedMin - m.downtimeMin) / m.failures) : null }));
    byMachine.sort((a, b) => (a.mtbfMin ?? Infinity) - (b.mtbfMin ?? Infinity) || b.failures - a.failures || a.code.localeCompare(b.code));
    const sum = (k) => byMachine.reduce((s, m) => s + m[k], 0);
    const plannedMin = sum('plannedMin');
    const downtimeMin = sum('downtimeMin');
    const failures = sum('failures');
    return { plannedMin, downtimeMin, failures, machines: byMachine.length, mtbfMin: failures ? Math.round(Math.max(0, plannedMin - downtimeMin) / failures) : null, byMachine };
}

// component = { id, name, parentId, parent{ id, name, parentId, parent{...} } } (tree ≤ 3 levels)
function componentPath(c) {
    const names = [];
    for (let x = c; x; x = x.parent) names.unshift(x.name);
    return names.join(' › ');
}
const comp = (c) => ({ id: c.id, name: c.name, path: componentPath(c) });
const monthOf = (d) => localDate(new Date(d)).slice(0, 7);

// Same machine › component failing ≥ minCount times in one Bangkok month (every impact). The actual
// component, else the reported one (not repaired yet); requests without either are left out.
function repeatFailures(rows, minCount) {
    const groups = new Map();
    for (const r of counted(rows)) {
        const c = r.actualComponent ?? r.reportedComponent;
        if (!c) continue;
        const month = monthOf(r.reportedAt);
        const key = `${r.machine.id}|${c.id}|${month}`;
        const g = groups.get(key) ?? { month, machine: pick(r.machine), component: comp(c), count: 0, codes: [] };
        g.count += 1;
        g.codes.push(r.code);
        groups.set(key, g);
    }
    return [...groups.values()]
        .filter((g) => g.count >= minCount)
        .sort((a, b) => b.month.localeCompare(a.month) || b.count - a.count || a.machine.code.localeCompare(b.machine.code));
}

// Reported vs actual component (spec §11), repaired requests only. near = the reporter picked the
// parent / grandparent of the real one (the group they could see) — not counted as wrong.
const ACCURACY_TOP = 10;
function componentAccuracy(rows) {
    const out = { total: 0, exact: 0, near: 0, different: 0, unspecified: 0 };
    const pairs = new Map();
    for (const r of counted(rows)) {
        const a = r.actualComponent;
        if (!a) continue;
        out.total += 1;
        const rep = r.reportedComponent;
        if (!rep) out.unspecified += 1;
        else if (rep.id === a.id) out.exact += 1;
        else if (rep.id === a.parentId || rep.id === a.parent?.parentId) out.near += 1;
        else {
            out.different += 1;
            const key = `${r.machine.id}|${rep.id}|${a.id}`;
            const p = pairs.get(key) ?? { machine: pick(r.machine), reported: comp(rep), actual: comp(a), count: 0 };
            p.count += 1;
            pairs.set(key, p);
        }
    }
    const pct = out.total ? Object.fromEntries(['exact', 'near', 'different', 'unspecified'].map((k) => [k, round1((out[k] / out.total) * 100)])) : null;
    const topMismatches = [...pairs.values()]
        .sort((a, b) => b.count - a.count || a.machine.code.localeCompare(b.machine.code) || a.reported.path.localeCompare(b.reported.path))
        .slice(0, ACCURACY_TOP);
    return { ...out, pct, topMismatches };
}

// Open work right now (not the report period). row + statusSince = when it entered its status.
const BACKLOG_TOP = 10;
function backlog(rows, now) {
    const open = rows.filter((r) => P.ACTIVE_STATUSES.includes(r.status));
    const ageOf = (t) => Math.max(0, Math.floor((now.getTime() - new Date(t).getTime()) / 60000));
    const items = open.map((r) => ({ id: r.id, code: r.code, status: r.status, impact: r.impact, machine: pick(r.machine), line: pick(r.line), reportedAt: r.reportedAt, ageMin: ageOf(r.reportedAt), inStatusMin: ageOf(r.statusSince ?? r.reportedAt) }));
    const byStatus = P.ACTIVE_STATUSES.map((status) => {
        const m = items.filter((i) => i.status === status).map((i) => i.inStatusMin);
        return m.length ? { status, count: m.length, avgMin: Math.round(m.reduce((a, b) => a + b, 0) / m.length), maxMin: Math.max(...m) } : null;
    }).filter(Boolean);
    const oldest = [...items].sort((a, b) => b.ageMin - a.ageMin || a.code.localeCompare(b.code)).slice(0, BACKLOG_TOP);
    return { total: items.length, byStatus, oldest };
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
    // B11-later sections (absent in summaries built before them)
    const mt = s.mtbf;
    if (mt) {
        kpiRows.push({ label: 'MTBF (นาที)', value: mt.available ? (mt.mtbfMin ?? 'ไม่มีการเสีย') : MTBF_REASON[mt.reason] });
        if (mt.available) kpiRows.push({ label: 'MTBF (ชม.)', value: mt.mtbfMin == null ? '' : hours(mt.mtbfMin) }, { label: 'MTBF: ครั้งที่เสีย (Line stop)', value: mt.failures }, { label: 'MTBF: เวลาทำงานตามแผน (ชม.)', value: hours(mt.plannedMin) });
    }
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
        ...(mt ? laterSheets(s) : []),
    ];
}

const MTBF_REASON = { NEED_RANGE: 'ต้องเลือกช่วงวันที่ครบ', IMPACT: 'คิดเฉพาะ Line stop', FUTURE: 'ช่วงวันที่ยังไม่เริ่ม' };

function laterSheets(s) {
    const a = s.accuracy;
    const pctOf = (k) => (a.pct ? a.pct[k] : '');
    return [
        {
            name: 'MTBF ตามเครื่อง',
            columns: [
                { header: 'เครื่อง', key: 'code', width: 14 },
                { header: 'ชื่อ', key: 'name', width: 22 },
                { header: 'ไลน์', key: 'line', width: 10 },
                { header: 'ครั้งที่เสีย', key: 'failures', width: 12 },
                { header: 'เวลาทำงานตามแผน (ชม.)', key: 'plannedHr', width: 22 },
                { header: 'Downtime สุทธิ (นาที)', key: 'downtimeMin', width: 20 },
                { header: 'MTBF (นาที)', key: 'mtbfMin', width: 14 },
                { header: 'MTBF (ชม.)', key: 'mtbfHr', width: 12 },
            ],
            rows: s.mtbf.available
                ? s.mtbf.byMachine.map((m) => ({ code: m.code, name: m.name, line: m.line?.code ?? '', failures: m.failures, plannedHr: hours(m.plannedMin), downtimeMin: m.downtimeMin, mtbfMin: m.mtbfMin ?? 'ไม่มีการเสีย', mtbfHr: m.mtbfMin == null ? '' : hours(m.mtbfMin) }))
                : [],
        },
        {
            name: 'จุดที่เสียซ้ำ',
            columns: [
                { header: 'เดือน', key: 'month', width: 10 },
                { header: 'เครื่อง', key: 'machine', width: 14 },
                { header: 'Component', key: 'component', width: 34 },
                { header: `จำนวนครั้ง (≥ ${s.repeat.minCount})`, key: 'count', width: 16 },
                { header: 'เลขใบ', key: 'codes', width: 60 },
            ],
            rows: s.repeat.groups.map((g) => ({ month: g.month, machine: g.machine.code, component: g.component.path, count: g.count, codes: g.codes.join(', ') })),
        },
        {
            name: 'งานค้าง',
            columns: [
                { header: 'เลขใบ', key: 'code', width: 16 },
                { header: 'สถานะ', key: 'status', width: 12 },
                { header: 'สถานะ (ไทย)', key: 'statusTh', width: 20 },
                { header: 'เครื่อง', key: 'machine', width: 14 },
                { header: 'ไลน์', key: 'line', width: 10 },
                { header: 'ค้างมา (นาที)', key: 'ageMin', width: 14 },
                { header: 'อยู่สถานะนี้ (นาที)', key: 'inStatusMin', width: 18 },
            ],
            rows: s.backlog.oldest.map((o) => ({ code: o.code, status: o.status, statusTh: STATUS_TH[o.status] ?? o.status, machine: o.machine.code, line: o.line.code ?? '', ageMin: o.ageMin, inStatusMin: o.inStatusMin })),
        },
        {
            name: 'จุดที่แจ้งเทียบจุดจริง',
            columns: [
                { header: 'กลุ่ม / คู่ที่ต่างกัน (เครื่อง · แจ้ง → จริง)', key: 'label', width: 60 },
                { header: 'จำนวน', key: 'count', width: 10 },
                { header: '%', key: 'pct', width: 8 },
            ],
            rows: [
                { label: 'ตรงกัน', count: a.exact, pct: pctOf('exact') },
                { label: 'ใกล้เคียง (แจ้งระดับแม่)', count: a.near, pct: pctOf('near') },
                { label: 'ต่างกัน', count: a.different, pct: pctOf('different') },
                { label: 'ผู้แจ้งไม่ได้ระบุ', count: a.unspecified, pct: pctOf('unspecified') },
                ...a.topMismatches.map((p) => ({ label: `${p.machine.code} · ${p.reported.path} → ${p.actual.path}`, count: p.count, pct: '' })),
            ],
        },
    ];
}

module.exports = { reportFilter, kpi, downtimeBy, componentBreakdown, pareto, manHourByTech, exportSheets, mtbfPeriod, machineScope, mtbf, repeatFailures, componentAccuracy, backlog };
