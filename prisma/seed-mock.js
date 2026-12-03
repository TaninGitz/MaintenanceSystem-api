// DEV ONLY — B18 mock data so people can see the whole system with realistic data (user 2026-11-30):
// lines Stamping Stator / Washing / Annealing / Office (+ the demo SG Stamping General, WD Welding — B21
// real lines 2026-12-03), machines with component trees,
// spare parts, failure codes, users of every role with cards, ~150 repair requests Sep–Nov 2026 and a
// few jobs open right now. Every repair story is replayed by utils/mockRepairStory (same status / work
// log rules as the app); downtime comes from utils/repairDowntime (same formula, 07:00 day start).
//
//   npm run seed:mock             → dry run: what would be created, writes nothing
//   npm run seed:mock -- --apply  → write it (run `npm run seed` + `npm run seed:demo` first)
//
// Master data is idempotent (existing codes are kept). Repairs are written once: if the mock lines
// already have repairs, that part is skipped (repairs can not be deleted — by design).
const bcrypt = require('bcryptjs');
const sharp = require('sharp');
const prisma = require('../utils/prismaClient');
const { mulberry32, rint, chance, pick, simulate, historicalPlan } = require('../utils/mockRepairStory');
const { defaultPriority } = require('../utils/repairFlow');
const { nextCode } = require('../utils/repairCode');
const { computeDowntime } = require('../utils/repairDowntime');
const { copyTree, TREE_STORES } = require('../utils/componentCopy');
const { savePhoto } = require('../utils/storageProvider');
const { opDate } = require('../utils/workCalendar');

const APPLY = process.argv.includes('--apply');
const SEED = 20261130;
const PASSWORD = 'demo1234';

// ---------------------------------------------------------------- master data
const DEPARTMENTS = [
    { code: 'PROD2', name: 'ฝ่ายผลิต 2' },
    { code: 'OFC', name: 'สำนักงาน' },
];
const LINES = [
    { code: 'SS', name: 'Stamping Stator', dept: 'PROD1' },
    { code: 'WS', name: 'Washing', dept: 'PROD2' },
    { code: 'AN', name: 'Annealing', dept: 'PROD2' },
    { code: 'OF', name: 'Office', dept: 'OFC' },
];
const MOCK_LINES = LINES.map((l) => l.code);
const NEW_TYPES = ['Heater', 'Conveyor', 'Electrical', 'Compressor', 'เกียร์']; // เกียร์: used by the Annealing tree + SP-GRS-EP2 (a fresh DB has no such type)

const T = (name, type, children) => ({ name, type, ...(children ? { children } : {}) });
const MODELS = {
    'Washer WS-1200': [
        T('ระบบปั๊มน้ำยาล้าง', 'System', [T('ปั๊มสเปรย์', 'Pump', [T('ซีลปั๊มสเปรย์', 'Seal')]), T('หัวฉีดสเปรย์', 'Valve')]),
        T('ระบบทำความร้อน', 'System', [T('ฮีตเตอร์ถังล้าง', 'Heater'), T('เทอร์โมคัปเปิลถังล้าง', 'Sensor')]),
        T('ระบบลำเลียง', 'System', [T('สายพานลำเลียง', 'Conveyor'), T('มอเตอร์ขับสายพาน', 'Motor')]),
        T('ระบบไฟฟ้า / ควบคุม', 'System', [T('ตู้คอนโทรล PLC', 'Electrical'), T('ลูกลอยวัดระดับ', 'Sensor')]),
    ],
    'Annealing Furnace AF-800': [
        T('ห้องเผา', 'System', [T('ฮีตเตอร์ห้องเผาโซน 1', 'Heater'), T('ฮีตเตอร์ห้องเผาโซน 2', 'Heater'), T('เทอร์โมคัปเปิลโซน 1', 'Sensor'), T('เทอร์โมคัปเปิลโซน 2', 'Sensor')]),
        T('ระบบลำเลียง', 'System', [T('สายพานตะแกรงเตาอบ', 'Conveyor'), T('มอเตอร์ขับสายพานเตา', 'Motor'), T('เกียร์ทดรอบ', 'เกียร์')]),
        T('ระบบแก๊สไนโตรเจน', 'System', [T('วาล์วไนโตรเจน', 'Valve'), T('เซนเซอร์ออกซิเจน', 'Sensor')]),
        T('ระบบน้ำหล่อเย็น', 'System', [T('ปั๊มน้ำหล่อเย็น', 'Pump', [T('ซีลปั๊มน้ำหล่อเย็น', 'Seal')])]),
        T('ตู้คอนโทรลอุณหภูมิ', 'Electrical'),
    ],
    'Air Conditioner 36000 BTU': [
        T('คอมเพรสเซอร์', 'Compressor'),
        T('มอเตอร์พัดลมคอยล์ร้อน', 'Motor'),
        T('บอร์ดควบคุม', 'Electrical'),
        T('เซนเซอร์อุณหภูมิห้อง', 'Sensor'),
    ],
    'Water Pump WP-2': [T('ปั๊มน้ำประปา', 'Pump', [T('ซีลกันน้ำ', 'Seal')]), T('มอเตอร์ปั๊ม', 'Motor'), T('สวิตช์แรงดัน', 'Electrical')],
    // seed-demo makes the Spot Weld model but no tree (a fresh DB had the weld machines empty → no repairs)
    'Spot Weld SW-5': [
        T('ชุดหัวเชื่อม', 'System', [T('กระบอกกดหัวเชื่อม', 'Cylinder', [T('ซีลกระบอกกด', 'Seal')]), T('วาล์วลมหัวเชื่อม', 'Valve')]),
        T('ระบบน้ำหล่อเย็นหัวเชื่อม', 'System', [T('ปั๊มน้ำหล่อเย็นหัวเชื่อม', 'Pump')]),
        T('ตู้ควบคุมการเชื่อม', 'Electrical'),
        T('เซนเซอร์ตำแหน่งชิ้นงาน', 'Sensor'),
    ],
    'Generator GEN-100': [T('เครื่องยนต์ดีเซล', 'Motor'), T('ชุดควบคุม ATS', 'Electrical'), T('เซนเซอร์ระดับน้ำมัน', 'Sensor')],
};
// seed-demo machines that get no tree there (only MC-A1 does) — filled only while still empty,
// so a DB where someone built them by hand keeps its own. from = copy that machine, else the model's template.
const DEMO_TREES = [
    { code: 'MC-A2', from: 'MC-A1' },
    { code: 'MC-A3', from: 'MC-A1' },
    { code: 'MC-S1' },
    { code: 'MC-S2', from: 'MC-S1' },
];
// copyFrom = an existing machine whose tree is copied (same model) — MC NO from the floor (B21)
const MACHINES = [
    { code: 'MC-A4', name: 'Press A4', line: 'SG', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-A5', name: 'Press A5', line: 'SG', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-D1', name: 'Press D1', line: 'SG', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-D2', name: 'Press D2', line: 'SG', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-D3', name: 'Press D3', line: 'SG', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-D4', name: 'Press D4', line: 'SG', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-D5', name: 'Press D5', line: 'SG', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-B1', name: 'Press B1', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-B2', name: 'Press B2', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-B3', name: 'Press B3', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-B4', name: 'Press B4', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-B5', name: 'Press B5', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-C1', name: 'Press C1', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-C2', name: 'Press C2', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-C3', name: 'Press C3', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-C4', name: 'Press C4', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-C5', name: 'Press C5', line: 'SS', model: 'Press 200T', copyFrom: 'MC-A1' },
    { code: 'MC-S3', name: 'Spot Weld S3', line: 'WD', model: 'Spot Weld SW-5', copyFrom: 'MC-S1' },
    { code: 'MC-S4', name: 'Spot Weld S4', line: 'WD', model: 'Spot Weld SW-5', copyFrom: 'MC-S1' },
    { code: 'MC-S5', name: 'Spot Weld S5', line: 'WD', model: 'Spot Weld SW-5', copyFrom: 'MC-S1' },
    { code: 'MC-S6', name: 'Spot Weld S6', line: 'WD', model: 'Spot Weld SW-5', copyFrom: 'MC-S1' },
    { code: 'MC-W1', name: 'เครื่องล้าง W1', line: 'WS', model: 'Washer WS-1200' },
    { code: 'MC-W2', name: 'เครื่องล้าง W2', line: 'WS', model: 'Washer WS-1200' },
    { code: 'MC-N1', name: 'เตาอบอ่อน N1', line: 'AN', model: 'Annealing Furnace AF-800' },
    { code: 'MC-N2', name: 'เตาอบอ่อน N2', line: 'AN', model: 'Annealing Furnace AF-800' },
    { code: 'MC-N3', name: 'เตาอบอ่อน N3', line: 'AN', model: 'Annealing Furnace AF-800' },
    { code: 'AC-OFF-01', name: 'แอร์ห้องประชุมใหญ่', line: 'OF', model: 'Air Conditioner 36000 BTU' },
    { code: 'AC-OFF-02', name: 'แอร์ห้องผู้จัดการ', line: 'OF', model: 'Air Conditioner 36000 BTU' },
    { code: 'AC-OFF-03', name: 'แอร์ห้องธุรการ', line: 'OF', model: 'Air Conditioner 36000 BTU' },
    { code: 'M-WP-01', name: 'ปั๊มน้ำอาคารสำนักงาน', line: 'OF', model: 'Water Pump WP-2' },
    { code: 'M-GEN-01', name: 'เครื่องปั่นไฟสำรอง', line: 'OF', model: 'Generator GEN-100' },
];
// seed-demo machines (not in MACHINES) → their line
const DEMO_LINE_OF = { 'MC-A1': 'SG', 'MC-A2': 'SG', 'MC-A3': 'SG', 'MC-S1': 'WD', 'MC-S2': 'WD' };
// Repairs are spread over these machines (weight = how often it breaks)
const WEIGHTS = {
    'MC-A1': 6, 'MC-A2': 3, 'MC-A3': 3, 'MC-A4': 2, 'MC-A5': 2, 'MC-D1': 3, 'MC-D2': 2, 'MC-D3': 2, 'MC-D4': 2, 'MC-D5': 1,
    'MC-B1': 3, 'MC-B2': 2, 'MC-B3': 2, 'MC-B4': 2, 'MC-B5': 1, 'MC-C1': 3, 'MC-C2': 2, 'MC-C3': 2, 'MC-C4': 1, 'MC-C5': 1,
    'MC-S1': 3, 'MC-S2': 2, 'MC-S3': 2, 'MC-S4': 2, 'MC-S5': 1, 'MC-S6': 1,
    'MC-W1': 6, 'MC-W2': 5, 'MC-N1': 6, 'MC-N2': 4, 'MC-N3': 3,
    'AC-OFF-01': 3, 'AC-OFF-02': 2, 'AC-OFF-03': 2, 'M-WP-01': 1, 'M-GEN-01': 1,
};

const FAILURE_CODES = [
    { group: 'SYMPTOM', code: 'S-06', name: 'ไฟฟ้าขัดข้อง / ไม่จ่ายไฟ', types: ['Electrical', 'Motor'] },
    { group: 'SYMPTOM', code: 'S-07', name: 'อุณหภูมิไม่ถึง', types: ['Heater', 'Sensor'] },
    { group: 'SYMPTOM', code: 'S-08', name: 'สายพานลื่น / ขาด', types: ['Conveyor'] },
    { group: 'SYMPTOM', code: 'S-09', name: 'ไม่เย็น', types: ['Compressor'] },
    { group: 'CAUSE', code: 'C-05', name: 'อุปกรณ์ไฟฟ้าเสื่อม', types: ['Electrical', 'Sensor', 'Heater'] },
    { group: 'CAUSE', code: 'C-06', name: 'สิ่งสกปรกอุดตัน' },
    { group: 'CAUSE', code: 'C-07', name: 'หลวม / คลายตัว' },
    { group: 'ACTION', code: 'A-05', name: 'ซ่อมระบบไฟฟ้า', types: ['Electrical', 'Sensor', 'Heater'] },
    { group: 'ACTION', code: 'A-06', name: 'ขันแน่น / ยึดใหม่' },
    { group: 'ACTION', code: 'A-07', name: 'เติมน้ำยา', types: ['Compressor'] },
];
const SPARE_PARTS = [
    { code: 'SP-BRG-6205', name: 'ลูกปืน 6205-2RS', unit: 'ตัว', types: ['Motor', 'Pump', 'Conveyor'] },
    { code: 'SP-BLT-B52', name: 'สายพาน B52', unit: 'เส้น', types: ['Conveyor', 'Motor'] },
    { code: 'SP-ORG-KIT', name: 'ชุดโอริงรวม', unit: 'ชุด', types: ['Seal', 'Valve'] },
    { code: 'SP-SEAL-HYD', name: 'ชุดซีลกระบอกไฮดรอลิก', unit: 'ชุด', types: ['Seal', 'Cylinder'] },
    { code: 'SP-SEAL-PMP', name: 'ซีลเพลาปั๊ม', unit: 'ตัว', types: ['Seal', 'Pump'] },
    { code: 'SP-SOL-24V', name: 'โซลินอยด์วาล์ว 24VDC', unit: 'ตัว', types: ['Valve'] },
    { code: 'SP-PRX-M12', name: 'Proximity sensor M12', unit: 'ตัว', types: ['Sensor'] },
    { code: 'SP-TC-K', name: 'เทอร์โมคัปเปิล Type K', unit: 'เส้น', types: ['Sensor', 'Heater'] },
    { code: 'SP-HTR-3KW', name: 'ฮีตเตอร์ 3kW', unit: 'ตัว', types: ['Heater'] },
    { code: 'SP-CTR-25A', name: 'แมกเนติกคอนแทคเตอร์ 25A', unit: 'ตัว', types: ['Electrical', 'Motor'] },
    { code: 'SP-FUSE-10A', name: 'ฟิวส์ 10A', unit: 'ตัว', types: ['Electrical'] },
    { code: 'SP-OIL-H68', name: 'น้ำมันไฮดรอลิก ISO VG68', unit: 'ลิตร', types: ['Pump', 'Cylinder'] },
    { code: 'SP-GRS-EP2', name: 'จาระบี EP2', unit: 'กก.', types: ['เกียร์', 'Conveyor'] },
    { code: 'SP-MESH-BELT', name: 'สายพานตะแกรงเตาอบ', unit: 'เมตร', types: ['Conveyor'] },
    { code: 'SP-R32', name: 'น้ำยาแอร์ R32', unit: 'กก.', types: ['Compressor'] },
    { code: 'SP-CAP-35UF', name: 'คาปาซิเตอร์ 35uF', unit: 'ตัว', types: ['Compressor', 'Motor'] },
    { code: 'SP-TIP-CU', name: 'ปลายอิเล็กโทรดเชื่อม', unit: 'ตัว', types: [] },
];
const LIQUID = ['ลิตร', 'กก.', 'เมตร'];

const USERS = [
    { employeeCode: 'req02', name: 'มานพ ขยันยิ่ง', role: 'REQUESTER', dept: 'PROD1', card: '7700000101' },
    { employeeCode: 'req03', name: 'สุดา ตั้งใจ', role: 'REQUESTER', dept: 'PROD2', card: '7700000102' },
    { employeeCode: 'req04', name: 'วิไล ใจเย็น', role: 'REQUESTER', dept: 'OFC', card: '7700000103' },
    { employeeCode: 'lead02', name: 'ชาตรี สู้งาน', role: 'REQUESTER_LEAD', dept: 'PROD2', card: '7700000104' },
    { employeeCode: 'lead03', name: 'พรทิพย์ เรียบร้อย', role: 'REQUESTER_LEAD', dept: 'OFC', card: '7700000105' },
    { employeeCode: 'tech02', name: 'สมปอง ช่างฝีมือ', role: 'TECHNICIAN', dept: 'MT', card: '7700000106' },
    { employeeCode: 'tech03', name: 'ธนา ไฟฟ้าดี', role: 'TECHNICIAN', dept: 'MT', card: '7700000107' },
    { employeeCode: 'tech04', name: 'อนุชา เครื่องกล', role: 'TECHNICIAN', dept: 'MT', card: '7700000108' },
    { employeeCode: 'tech05', name: 'กิตติ ซ่อมเก่ง', role: 'TECHNICIAN', dept: 'MT', card: '7700000109' },
    { employeeCode: 'leader02', name: 'สมบัติ ชำนาญ', role: 'LEADER', dept: 'MT', card: '7700000110' },
];
// who reports / confirms on each line (the line's department)
const LINE_PEOPLE = {
    SG: { reporter: 'req01', confirmer: 'lead01' },
    SS: { reporter: 'req02', confirmer: 'lead01' },
    WD: { reporter: 'req02', confirmer: 'lead01' },
    WS: { reporter: 'req03', confirmer: 'lead02' },
    AN: { reporter: 'req03', confirmer: 'lead02' },
    OF: { reporter: 'req04', confirmer: 'lead03' },
};
const TECHS = ['tech01', 'tech02', 'tech03', 'tech04', 'tech05', 'tech02', 'tech03', 'leader01', 'leader02'];

const PREVENTIONS = ['เพิ่มรายการตรวจในใบตรวจเช็คประจำวัน', 'ตั้งรอบเปลี่ยนตามชั่วโมงใช้งาน', 'ทำความสะอาดทุกสัปดาห์', 'อบรมผู้ใช้เครื่องเรื่องการใช้งานที่ถูกต้อง', 'สำรองอะไหล่ไว้ในคลัง 1 ชุด'];

// ---------------------------------------------------------------- helpers
const flatTree = (nodes, parent = null, out = []) => {
    for (const n of nodes) {
        out.push({ name: n.name, type: n.type, parent });
        if (n.children) flatTree(n.children, n.name, out);
    }
    return out;
};
const weighted = (rng, entries) => {
    const total = entries.reduce((t, [, w]) => t + w, 0);
    let x = rng() * total;
    for (const [k, w] of entries) if ((x -= w) < 0) return k;
    return entries[entries.length - 1][0];
};
const bkk = (s) => new Date(`${s}+07:00`);
const dayOfWeek = (dateStr) => new Date(`${dateStr}T00:00:00Z`).getUTCDay();

// A plain sample photo (no real pictures — user 2026-11-30): coloured background + text.
async function samplePhoto(code, machineCode, stage) {
    const bg = stage === 'DONE' ? '#2e7d5b' : '#b3261e';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720"><rect width="100%" height="100%" fill="${bg}"/>
<text x="50%" y="40%" font-family="Arial" font-size="72" fill="#fff" text-anchor="middle">SAMPLE PHOTO</text>
<text x="50%" y="55%" font-family="Arial" font-size="44" fill="#fff" text-anchor="middle">${code} · ${machineCode}</text>
<text x="50%" y="68%" font-family="Arial" font-size="40" fill="#fff" text-anchor="middle">${stage === 'DONE' ? 'AFTER REPAIR' : 'AT REPORT'}</text></svg>`;
    return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
}

// ---------------------------------------------------------------- master (idempotent)
async function ensureMaster(tx, log) {
    const deptId = Object.fromEntries((await tx.department.findMany({ where: { status: 'use' } })).map((d) => [d.code, d.id]));
    for (const d of DEPARTMENTS) {
        if (deptId[d.code]) continue;
        deptId[d.code] = (await tx.department.create({ data: d })).id;
        log(`+ แผนก ${d.code} ${d.name}`);
    }
    const lineId = Object.fromEntries((await tx.line.findMany({ where: { status: 'use' } })).map((l) => [l.code, l.id]));
    for (const l of LINES) {
        if (lineId[l.code]) continue;
        lineId[l.code] = (await tx.line.create({ data: { code: l.code, name: l.name, departmentId: deptId[l.dept] } })).id;
        log(`+ ไลน์ ${l.code} ${l.name}`);
    }
    const typeId = Object.fromEntries((await tx.componentType.findMany({ where: { status: 'use' } })).map((t) => [t.name, t.id]));
    for (const name of NEW_TYPES) {
        if (typeId[name]) continue;
        typeId[name] = (await tx.componentType.create({ data: { name } })).id;
        log(`+ ประเภท Component ${name}`);
    }
    for (const [name, tree] of Object.entries(MODELS)) {
        let model = await tx.machineModel.findUnique({ where: { name } });
        if (!model) {
            model = await tx.machineModel.create({ data: { name } });
            log(`+ รุ่น ${name}`);
        }
        if ((await tx.componentTemplate.count({ where: { modelId: model.id } })) === 0) {
            const add = async (nodes, parentId) => {
                for (const n of nodes) {
                    const row = await tx.componentTemplate.create({ data: { modelId: model.id, parentId, name: n.name, componentTypeId: typeId[n.type] ?? null } });
                    if (n.children) await add(n.children, row.id);
                }
            };
            await add(tree, null);
            log(`  แม่แบบ ${name} ${flatTree(tree).length} จุด`);
        }
    }
    for (const d of DEMO_TREES) {
        const row = await tx.machine.findUnique({ where: { code: d.code } });
        if (!row || (await tx.component.count({ where: { machineId: row.id } }))) continue;
        const n = d.from
            ? await copyTree(tx, TREE_STORES.component, (await tx.machine.findUnique({ where: { code: d.from } })).id, TREE_STORES.component, row.id)
            : await copyTree(tx, TREE_STORES.template, row.modelId, TREE_STORES.component, row.id);
        log(`+ โครงสร้างเครื่อง ${d.code} (${n} จุด)`);
    }
    for (const m of MACHINES) {
        if (await tx.machine.findUnique({ where: { code: m.code } })) continue;
        const model = (await tx.machineModel.findUnique({ where: { name: m.model } })) ?? (await tx.machineModel.create({ data: { name: m.model } }));
        const row = await tx.machine.create({ data: { code: m.code, name: m.name, modelId: model.id, lineId: lineId[m.line] } });
        const n = m.copyFrom
            ? await copyTree(tx, TREE_STORES.component, (await tx.machine.findUnique({ where: { code: m.copyFrom } })).id, TREE_STORES.component, row.id)
            : await copyTree(tx, TREE_STORES.template, model.id, TREE_STORES.component, row.id);
        log(`+ เครื่อง ${m.code} ${m.name} (${n} จุด)`);
    }
    for (const f of FAILURE_CODES) {
        if (await tx.failureCode.findUnique({ where: { code: f.code } })) continue;
        await tx.failureCode.create({ data: { group: f.group, code: f.code, name: f.name, componentTypes: { create: (f.types ?? []).map((t) => ({ componentTypeId: typeId[t] })) } } });
        log(`+ failure code ${f.code} ${f.name}`);
    }
    for (const s of SPARE_PARTS) {
        if (await tx.sparePart.findUnique({ where: { code: s.code } })) continue;
        await tx.sparePart.create({ data: { code: s.code, name: s.name, unit: s.unit, componentTypes: { create: s.types.map((t) => ({ componentTypeId: typeId[t] })) } } });
        log(`+ อะไหล่ ${s.code} ${s.name}`);
    }
    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    for (const u of USERS) {
        if (await tx.user.findUnique({ where: { employeeCode: u.employeeCode } })) continue;
        const role = await tx.role.findFirst({ where: { name: u.role, status: 'use' } });
        const user = await tx.user.create({ data: { employeeCode: u.employeeCode, name: u.name, departmentId: deptId[u.dept] } });
        await tx.userRole.create({ data: { userId: user.id, roleId: role.id } });
        await tx.authCredential.create({ data: { userId: user.id, passwordHash, mustChangePassword: false } });
        if (!(await tx.employeeCard.findUnique({ where: { cardNo: u.card } }))) await tx.employeeCard.create({ data: { userId: user.id, cardNo: u.card } });
        log(`+ ผู้ใช้ ${u.employeeCode} ${u.name} (${u.role}) บัตร ${u.card}`);
    }
}

// ---------------------------------------------------------------- repair plans (pure, from the RNG)
// Working days = the 2026 calendar of the demo (Sunday off; WD also Saturday). Days are 07:00 → 07:00.
function reportTimes(rng) {
    const out = [];
    for (let d = new Date('2026-09-01T00:00:00Z'); d <= new Date('2026-11-26T00:00:00Z'); d = new Date(d.getTime() + 86400000)) {
        const date = d.toISOString().slice(0, 10);
        if (dayOfWeek(date) === 0) continue;
        const n = weighted(rng, [[0, 1], [1, 3], [2, 4], [3, 3], [4, 1]]);
        for (let i = 0; i < n; i++) {
            const night = chance(rng, 0.25);
            const hh = night ? pick(rng, [19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5]) : rint(rng, 7, 18);
            const base = bkk(`${date}T${String(hh).padStart(2, '0')}:${String(rint(rng, 0, 59)).padStart(2, '0')}:00`);
            out.push(hh < 7 ? new Date(base.getTime() + 86400000) : base); // after midnight = same working day's night
        }
    }
    return out.sort((a, b) => a - b);
}

function planHistory(rng) {
    const plans = [];
    const busyUntil = {};
    const lineOf = { ...DEMO_LINE_OF, ...Object.fromEntries(MACHINES.map((m) => [m.code, m.line])) };
    const entries = Object.entries(WEIGHTS);
    // repeat-failure hot spot (B11-later report): MC-A1 cylinder seal leaks 4× in November
    const hot = ['2026-11-03T10:20', '2026-11-10T14:05', '2026-11-17T09:40', '2026-11-24T15:30'].map((s) => bkk(`${s}:00`));
    for (const reportedAt of [...reportTimes(rng), ...hot].sort((a, b) => a - b)) {
        const isHot = hot.some((h) => h.getTime() === reportedAt.getTime());
        let machine = isHot ? 'MC-A1' : null;
        for (let tries = 0; !machine && tries < 10; tries++) {
            const m = weighted(rng, entries);
            const line = lineOf[m];
            const date = opDate(reportedAt);
            if (line === 'WD' && dayOfWeek(date) === 6) continue; // WD works Mon–Fri
            if ((busyUntil[m] ?? 0) > reportedAt.getTime()) continue; // one job per machine at a time
            machine = m;
        }
        if (!machine || (busyUntil[machine] ?? 0) > reportedAt.getTime()) continue;
        const line = lineOf[machine];
        const office = line === 'OF';
        const impact = isHot ? 'LINE_STOP' : office ? weighted(rng, [['ABNORMAL', 4], ['LINE_STOP', 1]]) : weighted(rng, [['LINE_STOP', 35], ['ABNORMAL', 45], ['QUALITY', 20]]);
        let primary = pick(rng, TECHS);
        let helper = pick(rng, TECHS.filter((t) => t !== primary));
        const people = { ...LINE_PEOPLE[line], primary, helper };
        const steps = historicalPlan(rng, reportedAt, impact, people);
        const story = simulate(steps);
        const end = (story.closedAt ?? story.statusLogs.at(-1).at).getTime();
        busyUntil[machine] = end + 3600000;
        plans.push({ machine, line, impact, steps, story, hot: isHot, rngSeed: Math.floor(rng() * 1e9) });
    }
    return plans;
}

// Jobs open right now (relative to `now`) so the board / queue / line screen / home have work.
function planOpen(now) {
    const ago = (min) => new Date(now.getTime() - min * 60000);
    const job = (machine, line, impact, stoppedMin, steps) => ({ machine, line, impact, open: true, steps: [{ ...steps[0], stoppedAt: ago(stoppedMin) }, ...steps.slice(1)], story: simulate([{ ...steps[0] }, ...steps.slice(1)]), rngSeed: machine.length * 7919 });
    const r = (min, actor) => ({ action: 'report', at: ago(min), actor });
    const s = (action, min, actor, note) => ({ action, at: ago(min), actor, ...(note ? { note } : {}) });
    return [
        job('MC-W2', 'WS', 'LINE_STOP', 9, [r(6, 'req03')]),
        job('AC-OFF-01', 'OF', 'ABNORMAL', 40, [r(25, 'req04')]),
        job('MC-N1', 'AN', 'ABNORMAL', 50, [r(40, 'req03'), s('claim', 30, 'tech03')]),
        job('MC-A3', 'SG', 'LINE_STOP', 78, [r(75, 'req01'), s('claim', 70, 'tech02'), s('start', 65, 'tech02')]),
        job('MC-N2', 'AN', 'QUALITY', 170, [r(150, 'req03'), s('claim', 140, 'tech04'), s('start', 130, 'tech04'), s('join', 100, 'tech05'), s('startWork', 99, 'tech05')]),
        job('MC-W1', 'WS', 'ABNORMAL', 1600, [r(1580, 'req03'), s('claim', 1560, 'tech01'), s('start', 1550, 'tech01'), s('hold', 1460, 'tech01', 'รอฮีตเตอร์ 3kW — สั่งซื้อแล้ว รอของ 2 วัน')]),
        job('MC-S1', 'WD', 'ABNORMAL', 260, [r(240, 'req02'), s('claim', 225, 'leader02'), s('start', 220, 'leader02'), s('done', 90, 'leader02')]),
        job('MC-B1', 'SS', 'QUALITY', 200, [r(180, 'req02'), s('claim', 170, 'tech03'), s('start', 160, 'tech03'), s('done', 50, 'tech03')]),
    ];
}

// ---------------------------------------------------------------- write repairs
async function writeRepairs(tx, plans, log) {
    const users = Object.fromEntries((await tx.user.findMany({ select: { id: true, employeeCode: true, departmentId: true } })).map((u) => [u.employeeCode, u]));
    const machines = Object.fromEntries((await tx.machine.findMany({ include: { line: true } })).map((m) => [m.code, m]));
    const codes = await tx.failureCode.findMany({ where: { status: 'use' }, include: { componentTypes: true } });
    const parts = await tx.sparePart.findMany({ where: { status: 'use', code: { startsWith: 'SP-' } }, include: { componentTypes: true } });
    const compsOf = {};
    const leavesOf = async (machineId) => {
        if (!compsOf[machineId]) {
            const all = await tx.component.findMany({ where: { machineId, status: 'use' }, include: { componentType: true } });
            const parents = new Set(all.map((c) => c.parentId).filter(Boolean));
            compsOf[machineId] = { all, leaves: all.filter((c) => !parents.has(c.id) && c.componentTypeId) };
        }
        return compsOf[machineId];
    };
    const codesFor = (group, typeId) => {
        const linked = codes.filter((c) => c.group === group && c.componentTypes.some((t) => t.componentTypeId === typeId));
        const general = codes.filter((c) => c.group === group && c.componentTypes.length === 0);
        return linked.length ? linked : general;
    };
    const partsFor = (typeId) => parts.filter((p) => p.componentTypes.some((t) => t.componentTypeId === typeId));

    let n = 0;
    let photos = 0;
    for (const p of plans) {
        const rng = mulberry32(p.rngSeed);
        const m = machines[p.machine];
        const { story, steps } = p;
        const reporter = users[steps[0].actor];
        const { all, leaves } = await leavesOf(m.id);
        const actual = p.hot ? all.find((c) => c.name === 'ชุดซีลกระบอก') : pick(rng, leaves);
        const parent = all.find((c) => c.id === actual.parentId);
        const reportedComp = p.hot || chance(rng, 0.65) ? actual : chance(rng, 0.5) ? parent ?? null : pick(rng, leaves);
        const symptom = p.hot ? codes.find((c) => c.code === 'S-04') : pick(rng, codesFor('SYMPTOM', actual.componentTypeId));
        const finished = story.lastDoneAt != null;
        const cause = p.hot ? codes.find((c) => c.code === 'C-04') : pick(rng, codesFor('CAUSE', actual.componentTypeId));
        const action = p.hot ? codes.find((c) => c.code === 'A-04') : pick(rng, codesFor('ACTION', actual.componentTypeId));
        const reportedAt = steps[0].at;
        const code = await nextCode(tx, reportedAt);
        const r = await tx.repairRequest.create({
            data: {
                code,
                machineId: m.id,
                lineId: m.lineId,
                departmentId: reporter.departmentId,
                impact: p.impact,
                priority: defaultPriority(p.impact),
                status: story.status,
                stoppedAt: steps[0].stoppedAt,
                reportedAt,
                createdAt: reportedAt,
                reportedById: reporter.id,
                symptomCodeId: symptom?.id ?? null,
                symptomOther: symptom ? null : 'ทำงานผิดปกติ',
                reportedComponentId: reportedComp?.id ?? null,
                detail: `${symptom?.name ?? 'ผิดปกติ'} ที่${reportedComp?.name ?? 'ตัวเครื่อง'} — ${pick(rng, ['สังเกตตอนเริ่มกะ', 'ผู้ใช้เครื่องแจ้ง', 'มีเสียงผิดปกติก่อนหยุด', 'ตรวจพบระหว่างเดินเครื่อง'])}`,
                ...(finished
                    ? { actualComponentId: actual.id, causeCodeId: cause?.id ?? null, causeOther: cause ? null : 'ไม่ทราบสาเหตุ', actionCodeId: action?.id ?? null, actionOther: action ? null : 'แก้ไขแล้ว', prevention: chance(rng, 0.5) ? pick(rng, PREVENTIONS) : null }
                    : {}),
                holdReason: story.holdReason,
                firstAssignedAt: story.firstAssignedAt,
                lastDoneAt: story.lastDoneAt,
                closedAt: story.closedAt,
                closedById: story.closedBy ? users[story.closedBy].id : null,
                autoClosed: story.autoClosed,
                reworkCount: story.reworkCount,
            },
        });
        const logIds = [];
        for (const l of story.statusLogs) {
            const row = await tx.repairStatusLog.create({ data: { requestId: r.id, fromStatus: l.from, toStatus: l.to, actorId: l.actor ? users[l.actor].id : null, at: l.at, note: l.note } });
            logIds.push({ ...l, id: row.id });
        }
        for (const a of story.assignments) {
            await tx.assignment.create({ data: { requestId: r.id, userId: users[a.user].id, role: a.role, assignedById: users[a.user].id, joinedAt: a.joinedAt, leftAt: a.leftAt } });
        }
        for (const w of story.workLogs) await tx.workLog.create({ data: { requestId: r.id, userId: users[w.user].id, startedAt: w.startedAt, endedAt: w.endedAt } });
        // parts: WAITING on each hold round, USED when finished (60%)
        const options = partsFor(actual.componentTypeId);
        const qty = (part) => (LIQUID.includes(part.unit) ? rint(rng, 2, 10) : rint(rng, 1, 2));
        for (const h of logIds.filter((l) => l.to === 'ON_HOLD')) {
            const part = p.open && p.machine === 'MC-W1' ? parts.find((x) => x.code === 'SP-HTR-3KW') : options.length ? pick(rng, options) : null;
            if (part) await tx.repairPart.create({ data: { requestId: r.id, kind: 'WAITING', statusLogId: h.id, sparePartId: part.id, qty: 1 } });
        }
        if (finished && options.length && (p.hot || chance(rng, 0.6))) {
            const used = p.hot ? [parts.find((x) => x.code === 'SP-SEAL-HYD')] : [pick(rng, options), ...(chance(rng, 0.3) ? [pick(rng, parts)] : [])];
            for (const part of [...new Set(used)]) await tx.repairPart.create({ data: { requestId: r.id, kind: 'USED', sparePartId: part.id, qty: qty(part) } });
        }
        if (finished) {
            const { netMin } = await computeDowntime(tx, r);
            await tx.repairRequest.update({ where: { id: r.id }, data: { downtimeNetMin: netMin } });
        }
        // ~1 in 7 has a photo at report, a few also after the repair
        if (p.open ? p.impact === 'LINE_STOP' : chance(rng, 0.14)) {
            for (const stage of ['REPORT', ...(finished && chance(rng, 0.5) ? ['DONE'] : [])]) {
                const rel = await savePhoto(await samplePhoto(code, p.machine, stage), `repairs/${code.slice(3, 7)}/${code}`);
                const by = stage === 'DONE' ? users[story.assignments[0].user].id : reporter.id;
                await tx.attachment.create({ data: { requestId: r.id, stage, path: rel, uploadedById: by, createdAt: stage === 'DONE' ? story.lastDoneAt : reportedAt } });
                photos++;
            }
        }
        n++;
        if (n % 25 === 0) log(`  … ${n} ใบ`);
    }
    return { n, photos };
}

// ---------------------------------------------------------------- main
async function main() {
    if (process.env.NODE_ENV === 'production') throw new Error('seed-mock is for development only');
    for (const code of ['req01', 'lead01', 'tech01', 'leader01']) {
        if (!(await prisma.user.findUnique({ where: { employeeCode: code } }))) throw new Error(`${code} missing — run \`npm run seed:demo\` first`);
    }
    const rng = mulberry32(SEED);
    const now = new Date();
    const plans = [...planHistory(rng), ...planOpen(now)];

    const count = (f) => plans.filter(f).length;
    console.log(`${APPLY ? 'APPLY' : 'DRY RUN'} — mock data (dev DB)`);
    console.log(`  ไลน์ใหม่ ${LINES.map((l) => l.code + ' ' + l.name).join(', ')} · เครื่องใหม่ ${MACHINES.length} · อะไหล่ ${SPARE_PARTS.length} · failure code ${FAILURE_CODES.length} · ผู้ใช้ ${USERS.length} (รหัส ${PASSWORD})`);
    console.log(`  ใบซ่อมย้อนหลัง ${count((p) => !p.open)} ใบ (ก.ย.–พ.ย. 2026) · ปิด ${count((p) => !p.open && p.story.status === 'CLOSED')} (อัตโนมัติ ${count((p) => p.story.autoClosed)}) · ยกเลิก ${count((p) => p.story.status === 'CANCELLED')} · มีตีกลับ ${count((p) => p.story.reworkCount > 0)} · เคยรออะไหล่ ${count((p) => p.story.statusLogs.some((l) => l.to === 'ON_HOLD'))} · มีผู้ช่วย ${count((p) => p.story.assignments.length > 1)}`);
    console.log(`  จุดที่เสียซ้ำ MC-A1 ชุดซีลกระบอก (พ.ย.): ${count((p) => p.hot)} ครั้ง`);
    console.log(`  ผลกระทบ: Line stop ${count((p) => p.impact === 'LINE_STOP')} · ผิดปกติ ${count((p) => p.impact === 'ABNORMAL')} · คุณภาพ ${count((p) => p.impact === 'QUALITY')}`);
    console.log(`  งานเปิดอยู่ตอนนี้ ${count((p) => p.open)} ใบ: ${plans.filter((p) => p.open).map((p) => `${p.machine} ${p.story.status}`).join(', ')}`);
    const perMonth = {};
    for (const p of plans) perMonth[p.steps[0].at.toISOString().slice(0, 7)] = (perMonth[p.steps[0].at.toISOString().slice(0, 7)] ?? 0) + 1;
    console.log(`  ต่อเดือน: ${JSON.stringify(perMonth)}`);

    const already = await prisma.repairRequest.count({ where: { line: { code: { in: MOCK_LINES } } } });
    if (already) console.log(`\n  ไลน์ตัวอย่างมีใบซ่อมแล้ว ${already} ใบ → ข้ามส่วนใบซ่อม (ไม่สร้างซ้ำ)`);
    if (!APPLY) {
        console.log('\nNothing written. Re-run with --apply to save.');
        return;
    }
    await prisma.$transaction(async (tx) => ensureMaster(tx, (s) => console.log('  ' + s)), { timeout: 120000 });
    if (already) return;
    const res = await prisma.$transaction(async (tx) => writeRepairs(tx, plans, (s) => console.log(s)), { timeout: 900000, maxWait: 60000 });
    console.log(`\nบันทึกใบซ่อม ${res.n} ใบ · รูป ${res.photos} รูป — ผู้ใช้ตัวอย่างทุกคนรหัส ${PASSWORD}`);
}

main()
    .catch((e) => {
        console.error(e);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
