const { detailSheets } = require('../repairDetailExport');

// B26 (user 2026-12-03): one repair request → an Excel file. Input = GET /api/repair/:id result.
const T = (hhmm) => `2026-11-26T${hhmm}:00.000Z`; // UTC → +7 in the sheet
const base = () => ({
    code: 'MR-2611-0039',
    status: 'CLOSED',
    impact: 'LINE_STOP',
    priority: 'URGENT',
    machine: { code: 'MC-W2', name: 'เครื่องล้าง W2' },
    line: { code: 'WS', name: 'Washing' },
    department: { code: 'PROD2', name: 'ฝ่ายผลิต 2' },
    reportedBy: { name: 'ผู้แจ้ง ก' },
    stoppedAt: T('10:14'),
    reportedAt: T('10:17'),
    firstAssignedAt: T('10:25'),
    lastDoneAt: T('12:10'),
    closedAt: T('12:22'),
    closedBy: { name: 'หัวหน้า ข' },
    autoClosed: false,
    symptomCode: { name: 'อุณหภูมิไม่ถึง' },
    symptomOther: null,
    reportedComponent: { name: 'เทอร์โมคัปเปิล' },
    detail: 'มีเสียงผิดปกติ',
    actualComponent: { name: 'เทอร์โมคัปเปิล' },
    causeCode: { name: 'อุปกรณ์ไฟฟ้าเสื่อม' },
    causeOther: null,
    actionCode: null,
    actionOther: 'เปลี่ยนสายใหม่',
    prevention: null,
    holdReason: null,
    reworkCount: 0,
    primaryTech: { id: 14, name: 'ช่าง ค' },
    helpers: [{ id: 15, name: 'ช่าง ง' }],
    downtime: { grossMin: 116, netMin: 100, isFinal: true },
    timing: { responseMin: 8, rounds: 1 },
    manHourMin: 99,
    statusLogs: [
        { fromStatus: null, toStatus: 'OPEN', at: T('10:17'), actor: { name: 'ผู้แจ้ง ก' }, note: null },
        { fromStatus: 'DONE', toStatus: 'CLOSED', at: T('12:22'), actor: null, note: 'ปิดอัตโนมัติ' },
    ],
    team: [
        { user: { id: 14, name: 'ช่าง ค' }, role: 'PRIMARY', active: true, manMin: 99 },
        { user: { id: 15, name: 'ช่าง ง' }, role: 'HELPER', active: false, manMin: 0 },
    ],
    workLogs: [
        { userId: 14, startedAt: T('10:31'), endedAt: T('12:10'), autoCut: false, editedAt: null, editNote: null, editedByName: null },
        { userId: 15, startedAt: T('11:00'), endedAt: null, autoCut: false, editedAt: null, editNote: null, editedByName: null },
    ],
    parts: {
        used: [{ sparePart: { code: 'SP-TC-K', name: 'เทอร์โมคัปเปิล Type K', unit: 'เส้น' }, qty: 1 }, { sparePart: null, partOther: 'สายไฟ', unitOther: 'เมตร', qty: 2.5 }],
        waitingRounds: [{ at: T('11:20'), note: 'รอของ', lines: [{ sparePart: { code: 'SP-TC-K', name: 'เทอร์โมคัปเปิล Type K', unit: 'เส้น' }, qty: 1 }] }],
    },
});
const sheet = (d, name) => detailSheets(d).find((s) => s.name === name);
const info = (d) => Object.fromEntries(sheet(d, 'ข้อมูลใบ').rows.map((r) => [r.k, r.v]));

describe('detailSheets — sheets', () => {
    it('five sheets in order, each with columns', () => {
        const s = detailSheets(base());
        expect(s.map((x) => x.name)).toEqual(['ข้อมูลใบ', 'ประวัติสถานะ', 'ช่างในงาน', 'บันทึกเวลา', 'อะไหล่']);
        s.forEach((x) => expect(x.columns.length).toBeGreaterThan(0));
        s.forEach((x) => expect(x.name.length).toBeLessThanOrEqual(31)); // Excel sheet-name limit
    });
});

describe('ข้อมูลใบ (label / value rows)', () => {
    it('Thai labels, Bangkok times, code · name pairs', () => {
        const i = info(base());
        expect(i['เลขใบ']).toBe('MR-2611-0039');
        expect(i['สถานะ']).toBe('ปิดงาน');
        expect(i['ผลกระทบ']).toBe('เครื่องหยุด (Line stop)');
        expect(i['เครื่องจักร']).toBe('MC-W2 · เครื่องล้าง W2');
        expect(i['ไลน์']).toBe('WS · Washing');
        expect(i['เวลาเครื่องหยุด']).toBe('26/Nov/2026 17:14');
        expect(i['ผู้ช่วย']).toBe('ช่าง ง');
    });
    it('a code or the "other" text — whichever was used', () => {
        const i = info(base());
        expect(i['สาเหตุ']).toBe('อุปกรณ์ไฟฟ้าเสื่อม');
        expect(i['การแก้ไข']).toBe('เปลี่ยนสายใหม่');
    });
    it('numbers stay numbers (minutes) so Excel can add them up', () => {
        const i = info(base());
        expect(i['Response time (นาที)']).toBe(8);
        expect(i['Downtime ตามปฏิทิน (นาที)']).toBe(116);
        expect(i['Downtime สุทธิ (นาที)']).toBe(100);
        expect(i['Man-hour (นาที)']).toBe(99);
    });
    it('closed automatically → says so instead of a person', () => {
        expect(info({ ...base(), closedBy: null, autoClosed: true })['ปิดงานโดย']).toBe('ระบบ (ปิดอัตโนมัติ)');
    });
    it('still open: empty finish fields, downtime marked as running', () => {
        const d = { ...base(), status: 'IN_PROGRESS', lastDoneAt: null, closedAt: null, closedBy: null, downtime: { grossMin: 30, netMin: 30, isFinal: false } };
        const i = info(d);
        expect(i['ซ่อมเสร็จล่าสุด']).toBe('');
        expect(i['ปิดงานเมื่อ']).toBe('');
        expect(i['Downtime สุทธิ (นาที)']).toBe(30);
        expect(i['หมายเหตุ Downtime']).toBe('ยังไม่ซ่อมเสร็จ — นับถึงเวลาที่ export');
    });
    it('cancelled: no downtime (null) → blank', () => {
        const i = info({ ...base(), status: 'CANCELLED', downtime: null });
        expect(i['Downtime สุทธิ (นาที)']).toBe('');
    });
});

describe('ประวัติสถานะ', () => {
    it('one row per status change; system actor named; first row has no "from"', () => {
        const rows = sheet(base(), 'ประวัติสถานะ').rows;
        expect(rows).toEqual([
            { at: '26/Nov/2026 17:17', from: '', to: 'รอรับเรื่อง', actor: 'ผู้แจ้ง ก', note: '' },
            { at: '26/Nov/2026 19:22', from: 'รอยืนยัน', to: 'ปิดงาน', actor: 'ระบบ', note: 'ปิดอัตโนมัติ' },
        ]);
    });
});

describe('ช่างในงาน / บันทึกเวลา', () => {
    it('team: role in Thai, left the job marked', () => {
        expect(sheet(base(), 'ช่างในงาน').rows).toEqual([
            { name: 'ช่าง ค', role: 'ช่างหลัก', state: 'อยู่ในงาน', manMin: 99 },
            { name: 'ช่าง ง', role: 'ผู้ช่วย', state: 'ออกจากงานแล้ว', manMin: 0 },
        ]);
    });
    it('work logs: technician name from the team, minutes for closed blocks, running one marked', () => {
        const rows = sheet(base(), 'บันทึกเวลา').rows;
        expect(rows[0]).toMatchObject({ name: 'ช่าง ค', start: '26/Nov/2026 17:31', end: '26/Nov/2026 19:10', minutes: 99 });
        expect(rows[1]).toMatchObject({ name: 'ช่าง ง', end: 'กำลังทำ', minutes: '' });
    });
    it('cut automatically / edited → noted', () => {
        const d = base();
        d.workLogs[0] = { ...d.workLogs[0], autoCut: true, editedAt: T('13:00'), editNote: 'ลืมกดหยุด', editedByName: 'หัวหน้า จ' };
        expect(sheet(d, 'บันทึกเวลา').rows[0].note).toBe('ตัดอัตโนมัติ · แก้โดย หัวหน้า จ: ลืมกดหยุด');
    });
});

describe('อะไหล่', () => {
    it('used lines (master or typed) and every waiting round', () => {
        expect(sheet(base(), 'อะไหล่').rows).toEqual([
            { kind: 'ใช้', code: 'SP-TC-K', name: 'เทอร์โมคัปเปิล Type K', qty: 1, unit: 'เส้น', round: '' },
            { kind: 'ใช้', code: '', name: 'สายไฟ', qty: 2.5, unit: 'เมตร', round: '' },
            { kind: 'รอ', code: 'SP-TC-K', name: 'เทอร์โมคัปเปิล Type K', qty: 1, unit: 'เส้น', round: '26/Nov/2026 18:20 · รอของ' },
        ]);
    });
    it('no parts → sheet still there, no rows', () => {
        expect(sheet({ ...base(), parts: { used: [], waitingRounds: [] } }, 'อะไหล่').rows).toEqual([]);
    });
});
