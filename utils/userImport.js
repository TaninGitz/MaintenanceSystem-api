// Import users from Excel (B12c, spec §4.3 "นำเข้าผู้ใช้ครั้งแรกจาก Excel"). Pure.
// Decisions (user 2026-11-30): new users only — an existing employee code is skipped, never edited ·
// only the rows that are right are imported (bad rows are reported and skipped) · a card number in
// a NUMBER cell lost its leading zeros in Excel → padded to 10 digits; text must be exactly 10.
// User rules reuse validateUserInput (B12a); card rules mirror cardBindError (B12b).
const { ROLES } = require('./rbacMatrix');
const { validateUserInput } = require('./userInput');
const { normalizeCardNo } = require('./cardNo');

const IMPORT_MAX = 500; // bcrypt per new user — keep one request well under a couple of minutes

const TEMPLATE_COLUMNS = [
    { header: 'รหัสพนักงาน', key: 'employeeCode', width: 16 },
    { header: 'ชื่อ', key: 'name', width: 28 },
    { header: 'รหัสแผนก', key: 'department', width: 12 },
    { header: 'Role', key: 'roles', width: 30 },
    { header: 'เลขบัตร', key: 'cardNo', width: 14 },
];

// Thai labels as the UI shows them (front shared/roles — duplicated on purpose: the file is read here).
const ROLE_TH = {
    'ผู้แจ้งซ่อม': 'REQUESTER',
    'หัวหน้าไลน์': 'REQUESTER_LEAD',
    'ช่างซ่อมบำรุง': 'TECHNICIAN',
    'หัวหน้าช่าง': 'LEADER',
    'supervisor': 'SUPERVISOR',
    'supervisor ซ่อมบำรุง': 'SUPERVISOR',
    'admin': 'ADMIN',
};

const CARD_MSG = 'เลขบัตรต้องเป็นตัวเลข 10 หลัก';
const PADDED_MSG = 'เติม 0 หน้าเลขบัตรให้ครบ 10 หลัก';
const text = (v) => (v == null ? '' : String(v).trim());

function parseRoles(raw) {
    const parts = text(raw)
        .split(/[,，]/)
        .map((p) => p.trim().replace(/\s+/g, ' '))
        .filter(Boolean);
    if (!parts.length) return { ok: false, message: 'กรุณาระบุ Role' };
    const roles = [];
    const unknown = [];
    for (const p of parts) {
        const code = ROLES.find((r) => r === p.toUpperCase()) ?? ROLE_TH[p.toLowerCase()];
        if (!code) unknown.push(p);
        else if (!roles.includes(code)) roles.push(code);
    }
    if (unknown.length) return { ok: false, message: `ไม่รู้จัก Role: ${unknown.join(', ')}` };
    return { ok: true, roles };
}

function cardFromCell(v) {
    if (typeof v === 'number') {
        if (!Number.isInteger(v) || v < 0 || v > 9999999999) return { error: CARD_MSG };
        const s = String(v);
        return { cardNo: s.padStart(10, '0'), padded: s.length < 10 };
    }
    if (!text(v)) return { cardNo: null };
    const cardNo = normalizeCardNo(text(v));
    return cardNo ? { cardNo, padded: false } : { error: CARD_MSG };
}

// input rows = { row, employeeCode, name, department, roles, cardNo } (raw cell values).
// ctx = { existingCodes: Set<lower code>, departments: Map<lower code, { id, code }> (active only),
//         cardHolders: Map<cardNo, { employeeCode, name }> (active cards) }.
// → one result per row: status 'new' | 'skip' | 'error' + message. Only 'new' rows claim their
// employee code / card number, so a later duplicate of a bad row is still importable.
function parseImportRows(input, ctx) {
    const seenCodes = new Map(); // lower code → row
    const seenCards = new Map(); // cardNo → row
    return input.map((r) => {
        const employeeCode = text(r.employeeCode);
        const name = text(r.name);
        const base = { row: r.row, employeeCode, name, departmentCode: null, departmentId: null, roles: [], cardNo: null, cardPadded: false };
        const error = (message) => ({ ...base, status: 'error', message });
        const lower = employeeCode.toLowerCase();

        if (employeeCode && ctx.existingCodes.has(lower)) return { ...base, status: 'skip', message: 'มีในระบบแล้ว — ไม่แก้ไข' };
        if (employeeCode && seenCodes.has(lower)) return error(`รหัสพนักงานซ้ำกับแถว ${seenCodes.get(lower)}`);
        // code + name first (dummy ADMIN-only roles so the department rule can't fire yet)
        const basic = validateUserInput({ employeeCode, name, roles: ['ADMIN'], departmentId: null }, { create: true });
        if (!basic.ok) return error(basic.message);

        const deptText = text(r.department);
        const dept = deptText ? ctx.departments.get(deptText.toLowerCase()) : null;
        if (deptText && !dept) return error(`ไม่พบแผนก ${deptText} (หรือถูกลบแล้ว)`);
        base.departmentCode = dept?.code ?? null;
        base.departmentId = dept?.id ?? null;

        const roles = parseRoles(r.roles);
        if (!roles.ok) return error(roles.message);
        base.roles = roles.roles;
        const user = validateUserInput({ employeeCode, name, roles: roles.roles, departmentId: base.departmentId }, { create: true });
        if (!user.ok) return error(user.message);

        const card = cardFromCell(r.cardNo);
        if (card.error) return error(card.error);
        if (card.cardNo) {
            base.cardNo = card.cardNo;
            base.cardPadded = card.padded;
            const holder = ctx.cardHolders.get(card.cardNo);
            if (holder) return error(`บัตรนี้ใช้งานอยู่กับ ${holder.employeeCode} · ${holder.name}`);
            if (seenCards.has(card.cardNo)) return error(`เลขบัตรซ้ำกับแถว ${seenCards.get(card.cardNo)}`);
            seenCards.set(card.cardNo, r.row);
        }
        seenCodes.set(lower, r.row);
        return { ...base, status: 'new', message: base.cardPadded ? PADDED_MSG : '' };
    });
}

function importSummary(rows) {
    const out = { total: rows.length, new: 0, skip: 0, error: 0 };
    for (const r of rows) out[r.status]++;
    return out;
}

// Label per role for the template's reference sheet = the UI's label (front shared/roles); each one
// parses back through ROLE_TH (test keeps them in step).
const ROLE_LABEL = {
    REQUESTER: 'ผู้แจ้งซ่อม',
    REQUESTER_LEAD: 'หัวหน้าไลน์',
    TECHNICIAN: 'ช่างซ่อมบำรุง',
    LEADER: 'หัวหน้าช่าง',
    SUPERVISOR: 'Supervisor',
    ADMIN: 'Admin',
};

// Template download: the fill sheet FIRST (the import reads worksheets[0]) + reference sheets of the
// department codes (active ones, from the caller) and role labels the import accepts.
function templateSheets(departments) {
    const depts = departments.map((d) => ({ code: d.code, name: d.name })).sort((a, b) => a.code.localeCompare(b.code));
    const example = { employeeCode: 'E0001', name: 'ตัวอย่าง ชื่อ-นามสกุล', department: depts[0]?.code ?? 'PROD1', roles: ROLE_LABEL.REQUESTER, cardNo: '0012345678' };
    return [
        { name: 'นำเข้าผู้ใช้', columns: TEMPLATE_COLUMNS, rows: [example] },
        {
            name: 'รหัสแผนก',
            columns: [
                { header: 'รหัสแผนก (กรอกช่อง รหัสแผนก)', key: 'code', width: 30 },
                { header: 'ชื่อแผนก', key: 'name', width: 30 },
            ],
            rows: depts,
        },
        {
            name: 'Role',
            columns: [
                { header: 'Role (กรอกช่อง Role — หลาย Role คั่นด้วย , )', key: 'label', width: 44 },
                { header: 'รหัส Role (กรอกแทนได้)', key: 'code', width: 24 },
            ],
            rows: ROLES.map((code) => ({ label: ROLE_LABEL[code], code })),
        },
    ];
}

module.exports = { IMPORT_MAX, TEMPLATE_COLUMNS, parseRoles, cardFromCell, parseImportRows, importSummary, templateSheets };
