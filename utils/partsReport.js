// Parts report (B13c, spec §1 goal 4 — plan PM and spare stock). Pure; rows come from the report's
// scope (reportFilter — CANCELLED never counted) with `parts` (repair_parts) and, for waiting,
// `statusLogs`. Decisions (user 2026-11-30): rank by number of requests (units can't be compared),
// drill down by machine, "อื่นๆ" grouped by name + unit; a hold round's wait = its ON_HOLD log → the
// next log (or now), real time, counted in full for every part that round waited for.
const round2 = (n) => Math.round(n * 100) / 100;
const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');

function partKey(l) {
    if (l.sparePartId) return { key: `id:${l.sparePartId}`, code: l.sparePart.code, name: l.sparePart.name, unit: l.sparePart.unit, other: false };
    const name = norm(l.partOther);
    const unit = norm(l.unitOther);
    return { key: `other:${name.toLowerCase()}|${unit.toLowerCase()}`, code: null, name, unit, other: true };
}

const byCode = (a, b) => String(a.code ?? a.name).localeCompare(String(b.code ?? b.name), 'th');

// group lines → { ...part, qty, requestIds:Set, machineIds:Set, extra } with fn(entry, line, row)
function group(rows, kind, fn) {
    const out = new Map();
    for (const r of rows) {
        for (const l of r.parts ?? []) {
            if (l.kind !== kind) continue;
            const k = partKey(l);
            let e = out.get(k.key);
            if (!e) out.set(k.key, (e = { ...k, qty: 0, requestIds: new Set(), machineIds: new Set() }));
            e.qty = round2(e.qty + Number(l.qty));
            e.requestIds.add(r.id);
            if (r.machine) e.machineIds.add(r.machine.id);
            fn?.(e, l, r);
        }
    }
    return [...out.values()];
}

function partsUsage(rows) {
    return group(rows, 'USED', (e, l, r) => {
        if (!r.machine) return;
        e.byMachineMap ??= new Map();
        const m = e.byMachineMap.get(r.machine.id) ?? { machine: r.machine, qty: 0, requestIds: new Set() };
        m.qty = round2(m.qty + Number(l.qty));
        m.requestIds.add(r.id);
        e.byMachineMap.set(r.machine.id, m);
    })
        .map(({ key, requestIds, machineIds, byMachineMap, ...e }) => ({
            ...e,
            requests: requestIds.size,
            machines: machineIds.size,
            byMachine: [...(byMachineMap?.values() ?? [])]
                .map(({ requestIds: ids, ...m }) => ({ ...m, requests: ids.size }))
                .sort((a, b) => b.requests - a.requests || b.qty - a.qty || a.machine.code.localeCompare(b.machine.code)),
        }))
        .sort((a, b) => b.requests - a.requests || b.qty - a.qty || byCode(a, b));
}

// statusLogs of one request → Map<ON_HOLD log id, minutes until the next log (or now)>
function holdRoundMinutes(statusLogs, now) {
    const logs = [...statusLogs].sort((a, b) => a.id - b.id);
    const out = new Map();
    logs.forEach((l, i) => {
        if (l.toStatus !== 'ON_HOLD') return;
        const end = logs[i + 1]?.at ?? now;
        out.set(l.id, Math.max(0, Math.round((new Date(end) - new Date(l.at)) / 60000)));
    });
    return out;
}

function partsWaiting(rows, now) {
    const minutesOf = new Map(rows.map((r) => [r.id, holdRoundMinutes(r.statusLogs ?? [], now)]));
    return group(rows, 'WAITING', (e, l, r) => {
        e.rounds = (e.rounds ?? 0) + 1;
        e.waitMin = (e.waitMin ?? 0) + (minutesOf.get(r.id).get(l.statusLogId) ?? 0);
    })
        .map(({ key, requestIds, machineIds, ...e }) => ({ ...e, requests: requestIds.size, machines: machineIds.size }))
        .sort((a, b) => b.rounds - a.rounds || b.waitMin - a.waitMin || byCode(a, b));
}

const hours = (min) => Math.round((min / 60) * 100) / 100;
const codeCell = (p) => (p.other ? 'อื่นๆ' : p.code);

function partsSheets({ used, waiting }) {
    return [
        {
            name: 'อะไหล่ที่ใช้',
            columns: [
                { header: 'รหัส', key: 'code', width: 16 },
                { header: 'ชื่อ', key: 'name', width: 30 },
                { header: 'หน่วย', key: 'unit', width: 10 },
                { header: 'จำนวนใบ', key: 'requests', width: 10 },
                { header: 'จำนวนรวม', key: 'qty', width: 12 },
                { header: 'จำนวนเครื่อง', key: 'machines', width: 12 },
                { header: 'เครื่องที่ใช้', key: 'byMachine', width: 50 },
            ],
            rows: used.map((p) => ({
                code: codeCell(p),
                name: p.name,
                unit: p.unit,
                requests: p.requests,
                qty: p.qty,
                machines: p.machines,
                byMachine: p.byMachine.map((m) => `${m.machine.code} ×${m.qty} (${m.requests} ใบ)`).join(', '),
            })),
        },
        {
            name: 'อะไหล่ที่ทำให้ต้องรอ',
            columns: [
                { header: 'รหัส', key: 'code', width: 16 },
                { header: 'ชื่อ', key: 'name', width: 30 },
                { header: 'หน่วย', key: 'unit', width: 10 },
                { header: 'ครั้งที่รอ', key: 'rounds', width: 10 },
                { header: 'เวลารอรวม (ชม.)', key: 'waitHr', width: 14 },
                { header: 'จำนวนที่รอรวม', key: 'qty', width: 14 },
                { header: 'จำนวนใบ', key: 'requests', width: 10 },
                { header: 'จำนวนเครื่อง', key: 'machines', width: 12 },
            ],
            rows: waiting.map((p) => ({ code: codeCell(p), name: p.name, unit: p.unit, rounds: p.rounds, waitHr: hours(p.waitMin), qty: p.qty, requests: p.requests, machines: p.machines })),
        },
    ];
}

module.exports = { partsUsage, partsWaiting, holdRoundMinutes, partsSheets };
