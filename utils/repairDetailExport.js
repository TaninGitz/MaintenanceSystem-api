// B26 (user 2026-12-03) — one repair request → Excel sheets. Input = the GET /api/repair/:id result
// (RepairController.loadDetail), so the file shows exactly what the detail page shows. Labels / dates
// come from repairListFilter (same as the list export). Minutes stay numbers so Excel can add them up.
const { fmtDateTime, STATUS_TH, IMPACT_TH, PRIORITY_TH } = require('./repairListFilter');

const label = (x) => (x ? `${x.code} · ${x.name}` : '');
const codeOr = (code, other) => code?.name ?? other ?? '';
const num = (v) => (v == null ? '' : v);
const ROLE_TH = { PRIMARY: 'ช่างหลัก', HELPER: 'ผู้ช่วย' };
const minutesOf = (a, b) => Math.round((new Date(b) - new Date(a)) / 60000);

function infoRows(d) {
    const dt = d.downtime;
    const rows = [
        ['เลขใบ', d.code],
        ['สถานะ', STATUS_TH[d.status] ?? d.status],
        ['ผลกระทบ', IMPACT_TH[d.impact] ?? d.impact],
        ['ความเร่งด่วน', PRIORITY_TH[d.priority] ?? d.priority],
        ['เครื่องจักร', label(d.machine)],
        ['ไลน์', label(d.line)],
        ['แผนกที่แจ้ง', label(d.department)],
        ['ผู้แจ้ง', d.reportedBy?.name ?? ''],
        ['เวลาเครื่องหยุด', fmtDateTime(d.stoppedAt)],
        ['แจ้งเมื่อ', fmtDateTime(d.reportedAt)],
        ['อาการ', codeOr(d.symptomCode, d.symptomOther)],
        ['จุดที่เสียที่แจ้ง', d.reportedComponent?.name ?? ''],
        ['รายละเอียด', d.detail ?? ''],
        ['ช่างหลัก', d.primaryTech?.name ?? ''],
        ['ผู้ช่วย', (d.helpers ?? []).map((h) => h.name).join(', ')],
        ['รับงานเมื่อ', fmtDateTime(d.firstAssignedAt)],
        ['รออะไหล่ล่าสุด', d.holdReason ?? ''],
        ['ซ่อมเสร็จล่าสุด', fmtDateTime(d.lastDoneAt)],
        ['จุดเสียจริง', d.actualComponent?.name ?? ''],
        ['สาเหตุ', codeOr(d.causeCode, d.causeOther)],
        ['การแก้ไข', codeOr(d.actionCode, d.actionOther)],
        ['มาตรการป้องกัน', d.prevention ?? ''],
        ['รอบการซ่อม', num(d.timing?.rounds)],
        ['ตีกลับ (ครั้ง)', num(d.reworkCount)],
        ['Response time (นาที)', num(d.timing?.responseMin)],
        ['Downtime ตามปฏิทิน (นาที)', num(dt?.grossMin)],
        ['Downtime สุทธิ (นาที)', num(dt?.netMin)],
        ['หมายเหตุ Downtime', dt && !dt.isFinal ? 'ยังไม่ซ่อมเสร็จ — นับถึงเวลาที่ export' : ''],
        ['Man-hour (นาที)', num(d.manHourMin)],
        ['ปิดงานเมื่อ', fmtDateTime(d.closedAt)],
        ['ปิดงานโดย', d.autoClosed ? 'ระบบ (ปิดอัตโนมัติ)' : (d.closedBy?.name ?? '')],
    ];
    return rows.map(([k, v]) => ({ k, v }));
}

function partRow(kind, l, round = '') {
    const p = l.sparePart;
    return { kind, code: p?.code ?? '', name: p?.name ?? l.partOther ?? '', qty: Number(l.qty), unit: p?.unit ?? l.unitOther ?? '', round };
}

/** GET /api/repair/:id result → [{ name, columns, rows }] for excelHelper.sendExcelWorkbook. */
function detailSheets(d) {
    const nameOf = Object.fromEntries((d.team ?? []).map((t) => [t.user.id, t.user.name]));
    return [
        {
            name: 'ข้อมูลใบ',
            columns: [{ header: 'หัวข้อ', key: 'k', width: 28 }, { header: 'ค่า', key: 'v', width: 60 }],
            rows: infoRows(d),
        },
        {
            name: 'ประวัติสถานะ',
            columns: [
                { header: 'เวลา', key: 'at', width: 20 },
                { header: 'จาก', key: 'from', width: 14 },
                { header: 'เป็น', key: 'to', width: 14 },
                { header: 'ผู้ทำรายการ', key: 'actor', width: 24 },
                { header: 'หมายเหตุ', key: 'note', width: 40 },
            ],
            rows: (d.statusLogs ?? []).map((l) => ({
                at: fmtDateTime(l.at),
                from: l.fromStatus ? (STATUS_TH[l.fromStatus] ?? l.fromStatus) : '',
                to: STATUS_TH[l.toStatus] ?? l.toStatus,
                actor: l.actor?.name ?? 'ระบบ',
                note: l.note ?? '',
            })),
        },
        {
            name: 'ช่างในงาน',
            columns: [
                { header: 'ช่าง', key: 'name', width: 24 },
                { header: 'บทบาท', key: 'role', width: 12 },
                { header: 'สถานะ', key: 'state', width: 16 },
                { header: 'Man-hour (นาที)', key: 'manMin', width: 16 },
            ],
            rows: (d.team ?? []).map((t) => ({ name: t.user.name, role: ROLE_TH[t.role] ?? t.role, state: t.active ? 'อยู่ในงาน' : 'ออกจากงานแล้ว', manMin: t.manMin })),
        },
        {
            name: 'บันทึกเวลา',
            columns: [
                { header: 'ช่าง', key: 'name', width: 24 },
                { header: 'เริ่ม', key: 'start', width: 20 },
                { header: 'สิ้นสุด', key: 'end', width: 20 },
                { header: 'นาที', key: 'minutes', width: 10 },
                { header: 'หมายเหตุ', key: 'note', width: 40 },
            ],
            rows: (d.workLogs ?? []).map((w) => ({
                name: nameOf[w.userId] ?? '',
                start: fmtDateTime(w.startedAt),
                end: w.endedAt ? fmtDateTime(w.endedAt) : 'กำลังทำ',
                minutes: w.endedAt ? minutesOf(w.startedAt, w.endedAt) : '',
                note: [w.autoCut ? 'ตัดอัตโนมัติ' : '', w.editedAt ? `แก้โดย ${w.editedByName ?? ''}: ${w.editNote ?? ''}` : ''].filter(Boolean).join(' · '),
            })),
        },
        {
            name: 'อะไหล่',
            columns: [
                { header: 'ประเภท', key: 'kind', width: 10 },
                { header: 'รหัส', key: 'code', width: 16 },
                { header: 'ชื่อ', key: 'name', width: 32 },
                { header: 'จำนวน', key: 'qty', width: 10 },
                { header: 'หน่วย', key: 'unit', width: 10 },
                { header: 'รอบที่รอ', key: 'round', width: 36 },
            ],
            rows: [
                ...(d.parts?.used ?? []).map((l) => partRow('ใช้', l)),
                ...(d.parts?.waitingRounds ?? []).flatMap((r) => r.lines.map((l) => partRow('รอ', l, [fmtDateTime(r.at), r.note].filter(Boolean).join(' · ')))),
            ],
        },
    ];
}

module.exports = { detailSheets };
