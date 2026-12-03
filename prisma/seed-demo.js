// DEV ONLY — demo departments + lines + one user per role (+ one inactive user) for trying out
// permissions. Password for all: demo1234 (no forced change). Run AFTER `npm run seed`:
//   npm run seed:demo
// Idempotent: existing employeeCodes / card numbers are skipped. Refuses to run with NODE_ENV=production.
const bcrypt = require('bcryptjs');
const prisma = require('../utils/prismaClient');

const DEPARTMENTS = [
    { code: 'PROD1', name: 'ฝ่ายผลิต 1' },
    { code: 'MT', name: 'ซ่อมบำรุง' },
];

// Production lines (B3) — the factory's real lines (B21, user 2026-12-03). seed-mock adds the rest.
const LINES = [
    { code: 'SG', name: 'Stamping General', dept: 'PROD1' },
    { code: 'WD', name: 'Welding', dept: 'PROD1' },
];

// Machines (B4a) — codes = MC NO on the floor with an "MC-" prefix (B21).
const MACHINES = [
    { code: 'MC-A1', name: 'Press A1', model: 'Press 200T', line: 'SG' },
    { code: 'MC-A2', name: 'Press A2', model: 'Press 200T', line: 'SG' },
    { code: 'MC-A3', name: 'Press A3', model: 'Press 200T', line: 'SG' },
    { code: 'MC-S1', name: 'Spot Weld S1', model: 'Spot Weld SW-5', line: 'WD' },
    { code: 'MC-S2', name: 'Spot Weld S2', model: 'Spot Weld SW-5', line: 'WD' },
];

// Component types + one machine's tree (B4b) — from the mockup. Copy it to the other
// presses with "คัดลอกจากเครื่องอื่น" in the UI.
const COMPONENT_TYPES = ['System', 'Pump', 'Seal', 'Cylinder', 'Valve', 'Motor', 'Sensor'];
const HOLIDAYS = [
    { date: '2026-12-05', name: 'วันพ่อแห่งชาติ' },
    { date: '2026-12-10', name: 'วันรัฐธรรมนูญ' },
    { date: '2026-12-31', name: 'วันสิ้นปี' },
];
const FAILURE_CODES = [
    { group: 'SYMPTOM', code: 'S-01', name: 'ไม่ทำงาน' },
    { group: 'SYMPTOM', code: 'S-02', name: 'เสียงดังผิดปกติ' },
    { group: 'SYMPTOM', code: 'S-03', name: 'ร้อนเกิน' },
    { group: 'SYMPTOM', code: 'S-04', name: 'รั่ว', types: ['Seal', 'Cylinder', 'Valve', 'Pump'] },
    { group: 'SYMPTOM', code: 'S-05', name: 'แรงดันตก', types: ['Pump', 'Valve'] },
    { group: 'CAUSE', code: 'C-01', name: 'สึกหรอ' },
    { group: 'CAUSE', code: 'C-02', name: 'ขาดการหล่อลื่น' },
    { group: 'CAUSE', code: 'C-03', name: 'ใช้งานผิดวิธี' },
    { group: 'CAUSE', code: 'C-04', name: 'ซีลเสื่อมสภาพ', types: ['Seal'] },
    { group: 'ACTION', code: 'A-01', name: 'เปลี่ยน' },
    { group: 'ACTION', code: 'A-02', name: 'ปรับตั้ง' },
    { group: 'ACTION', code: 'A-03', name: 'ทำความสะอาด' },
    { group: 'ACTION', code: 'A-04', name: 'เปลี่ยนซีล', types: ['Seal', 'Cylinder'] },
];
const PRESS_TREE = [
    { name: 'ระบบไฮดรอลิก', type: 'System', children: [
        { name: 'ปั๊มไฮดรอลิก', type: 'Pump', children: [{ name: 'ซีลเพลา', type: 'Seal' }] },
        { name: 'กระบอกสูบหลัก', type: 'Cylinder', children: [{ name: 'ชุดซีลกระบอก', type: 'Seal' }] },
        { name: 'Solenoid valve SV-1', type: 'Valve' },
    ] },
    { name: 'ระบบไฟฟ้า / ควบคุม', type: 'System', children: [
        { name: 'มอเตอร์หลัก', type: 'Motor' },
        { name: 'Safety light curtain LC-2', type: 'Sensor' },
    ] },
];

const USERS = [
    { employeeCode: 'req01', name: 'สมชาย ใจดี', role: 'REQUESTER', dept: 'PROD1' },
    { employeeCode: 'lead01', name: 'สมศักดิ์ รักงาน', role: 'REQUESTER_LEAD', dept: 'PROD1' },
    { employeeCode: 'tech01', name: 'วีระ กล้าหาญ', role: 'TECHNICIAN', dept: 'MT' },
    { employeeCode: 'leader01', name: 'ประยุทธ์ มั่นคง', role: 'LEADER', dept: 'MT' },
    { employeeCode: 'sup01', name: 'ประเสริฐ มีสุข', role: 'SUPERVISOR', dept: 'MT' },
    { employeeCode: 'off01', name: 'ผู้ใช้ ปิดใช้งาน', role: 'REQUESTER', dept: 'PROD1', status: 'inactive' },
];

// RFID cards (B2b). The first two are real cards tested with the line reader (History
// "B2b prep"); the rest are made-up numbers you can "tap" by typing fast in tests.
const CARDS = [
    { cardNo: '1192853835', employeeCode: 'req01' },
    { cardNo: '0157616269', employeeCode: 'tech01' },
    { cardNo: '0000000002', employeeCode: 'lead01' },
    { cardNo: '0000000004', employeeCode: 'leader01' },
    { cardNo: '0000000005', employeeCode: 'sup01' },
    { cardNo: '0000000006', employeeCode: 'off01' }, // active card, inactive user
    { cardNo: '0000000099', employeeCode: 'req01', status: 'revoked' }, // lost card
];

async function main() {
    if (process.env.NODE_ENV === 'production') throw new Error('seed-demo is for development only');

    const deptId = {};
    for (const d of DEPARTMENTS) {
        const row =
            (await prisma.department.findFirst({ where: { code: d.code, status: 'use' } })) ??
            (await prisma.department.create({ data: d }));
        deptId[d.code] = row.id;
    }

    for (const l of LINES) {
        if (await prisma.line.findFirst({ where: { code: l.code, status: 'use' } })) continue;
        await prisma.line.create({ data: { code: l.code, name: l.name, departmentId: deptId[l.dept] } });
        console.log(`  + line ${l.code} · ${l.name}`);
    }

    for (const m of MACHINES) {
        if (await prisma.machine.findUnique({ where: { code: m.code } })) continue;
        const line = await prisma.line.findFirst({ where: { code: m.line, status: 'use' } });
        // B14a: model is a MachineModel row (name never reused — find it whatever its status)
        const model = (await prisma.machineModel.findUnique({ where: { name: m.model } })) ?? (await prisma.machineModel.create({ data: { name: m.model } }));
        await prisma.machine.create({ data: { code: m.code, name: m.name, modelId: model.id, lineId: line.id } });
        console.log(`  + machine ${m.code}`);
    }

    const typeId = {};
    for (const name of COMPONENT_TYPES) {
        const row =
            (await prisma.componentType.findFirst({ where: { name, status: 'use' } })) ??
            (await prisma.componentType.create({ data: { name } }));
        typeId[name] = row.id;
    }
    const press1 = await prisma.machine.findUnique({ where: { code: 'MC-A1' } });
    if ((await prisma.component.count({ where: { machineId: press1.id } })) === 0) {
        const add = async (nodes, parentId) => {
            for (const n of nodes) {
                const row = await prisma.component.create({ data: { machineId: press1.id, parentId, name: n.name, componentTypeId: typeId[n.type] } });
                if (n.children) await add(n.children, row.id);
            }
        };
        await add(PRESS_TREE, null);
        console.log('  + components on MC-A1');
    }

    // Failure codes (B4c, spec §5.2) — types = bound to those component types, none = general.
    for (const f of FAILURE_CODES) {
        if (await prisma.failureCode.findUnique({ where: { code: f.code } })) continue;
        await prisma.failureCode.create({
            data: { group: f.group, code: f.code, name: f.name, componentTypes: { create: (f.types ?? []).map((t) => ({ componentTypeId: typeId[t] })) } },
        });
        console.log(`  + failure code ${f.code}`);
    }

    // Working calendar 2026 (B5): factory = Sunday off, line WD = Sat+Sun, a few holidays.
    if ((await prisma.weeklyOffDay.count({ where: { year: 2026 } })) === 0) {
        const wd = await prisma.line.findFirst({ where: { code: 'WD', status: 'use' } });
        await prisma.weeklyOffDay.create({ data: { year: 2026, lineId: null, weekdays: '0' } });
        if (wd) await prisma.weeklyOffDay.create({ data: { year: 2026, lineId: wd.id, weekdays: '0,6' } });
        console.log('  + weekly off 2026 (factory Sun, WD Sat+Sun)');
    }
    for (const h of HOLIDAYS) {
        const date = new Date(`${h.date}T00:00:00Z`);
        if (await prisma.companyHoliday.findFirst({ where: { date, status: 'use' } })) continue;
        await prisma.companyHoliday.create({ data: { date, name: h.name } });
        console.log(`  + holiday ${h.date}`);
    }

    const passwordHash = await bcrypt.hash('demo1234', 10);
    for (const u of USERS) {
        if (await prisma.user.findUnique({ where: { employeeCode: u.employeeCode } })) continue;
        const role = await prisma.role.findFirst({ where: { name: u.role, status: 'use' } });
        if (!role) throw new Error(`Role ${u.role} missing — run \`npm run seed\` first`);

        await prisma.$transaction(async (tx) => {
            const user = await tx.user.create({
                data: { employeeCode: u.employeeCode, name: u.name, departmentId: deptId[u.dept], status: u.status ?? 'use' },
            });
            await tx.userRole.create({ data: { userId: user.id, roleId: role.id } });
            await tx.authCredential.create({ data: { userId: user.id, passwordHash, mustChangePassword: false } });
        });
        console.log(`  + ${u.employeeCode} (${u.role})`);
    }

    for (const c of CARDS) {
        if (await prisma.employeeCard.findFirst({ where: { cardNo: c.cardNo } })) continue;
        const user = await prisma.user.findUnique({ where: { employeeCode: c.employeeCode } });
        const revoked = c.status === 'revoked';
        await prisma.employeeCard.create({
            data: { userId: user.id, cardNo: c.cardNo, status: revoked ? 'revoked' : 'active', revokedAt: revoked ? new Date() : null },
        });
        console.log(`  + card ${c.cardNo} → ${c.employeeCode}${revoked ? ' (revoked)' : ''}`);
    }
    console.log('Demo seed complete — password for all demo users: demo1234');
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());
