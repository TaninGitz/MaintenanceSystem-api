// System settings (B12d) — the values the spec marks "ตั้งค่าได้". This file is the single place
// that defines them: key, group, label, unit, allowed range (user 2026-11-30) and the default
// (= the constant the system ran with before B12d, so an empty system_settings table behaves
// exactly as before). DB rows are read through utils/settings.load(); every consumer receives the
// merged object (S.KEY) — never read a raw row. All values are integers.
const SETTING_GROUPS = [
    { key: 'session', label: 'การเข้าใช้งาน' },
    { key: 'notify', label: 'แจ้งเตือน / ปิดใบอัตโนมัติ' },
    { key: 'repair', label: 'ใบแจ้งซ่อม / เวลาทำงาน' },
    { key: 'report', label: 'รายงาน' },
];

const SETTING_DEFS = [
    { key: 'IDLE_CARD_MIN', group: 'session', label: 'ไม่มีการใช้งาน → ออกจากระบบ (เข้าด้วยบัตร)', unit: 'นาที', min: 1, max: 60, default: 5 },
    { key: 'IDLE_PASSWORD_HOURS', group: 'session', label: 'ไม่มีการใช้งาน → ออกจากระบบ (เข้าด้วยรหัสผ่าน)', unit: 'ชม.', min: 1, max: 24, default: 8 },
    { key: 'ESCALATE_OPEN_MIN', group: 'notify', label: 'ยังไม่มีคนรับงานเกิน → แจ้งหัวหน้าช่าง (Line stop แจ้ง Supervisor ด้วย)', unit: 'นาที', min: 1, max: 120, default: 10 },
    { key: 'ESCALATE_SUP_MIN', group: 'notify', label: 'ยังไม่มีคนรับงานเกิน → แจ้ง Supervisor', unit: 'นาที', min: 1, max: 240, default: 20 },
    { key: 'CONFIRM_REMIND_HOURS', group: 'notify', label: 'ซ่อมเสร็จแล้วยังไม่ยืนยัน → เตือนทุก', unit: 'ชม.', min: 1, max: 24, default: 2 },
    { key: 'AUTO_CLOSE_WORK_HOURS', group: 'notify', label: 'ซ่อมเสร็จแล้วไม่มีการตีกลับ → ปิดใบอัตโนมัติ (นับเวลาทำงาน)', unit: 'ชม.', min: 1, max: 168, default: 12 },
    { key: 'STOPPED_AT_MAX_BACK_HOURS', group: 'repair', label: 'เวลาเครื่องหยุดย้อนหลังได้ไม่เกิน', unit: 'ชม.', min: 1, max: 72, default: 12 },
    { key: 'WORKLOG_AUTO_CUT_HOURS', group: 'repair', label: 'จับเวลาทำงานค้างเกิน → ตัดอัตโนมัติ (ลืมกดหยุด)', unit: 'ชม.', min: 1, max: 24, default: 8 },
    { key: 'RESPONSE_TARGET_MIN', group: 'report', label: 'เป้า Response (แจ้ง → รับงาน)', unit: 'นาที', min: 1, max: 240, default: 10 },
    { key: 'REPEAT_FAILURE_MIN', group: 'report', label: 'จุดที่เสียซ้ำ: จำนวนครั้งในเดือนเดียวกันตั้งแต่', unit: 'ครั้ง', min: 2, max: 20, default: 3 },
];

const DEF = Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d]));

function defaultSettings() {
    return Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d.default]));
}

const inRange = (d, v) => Number.isInteger(v) && v >= d.min && v <= d.max;

// Cross-field rule: the supervisor step must come after the leader step (spec §9.3 X < Y).
const escalationOrderOk = (s) => s.ESCALATE_SUP_MIN > s.ESCALATE_OPEN_MIN;

// DB rows → full settings object. Anything a hand-edited row could break falls back to the default.
function mergeSettings(rows) {
    const s = defaultSettings();
    for (const row of rows ?? []) {
        const d = DEF[row?.key];
        if (d && inRange(d, row.value)) s[d.key] = row.value;
    }
    if (!escalationOrderOk(s)) {
        s.ESCALATE_OPEN_MIN = DEF.ESCALATE_OPEN_MIN.default;
        s.ESCALATE_SUP_MIN = DEF.ESCALATE_SUP_MIN.default;
    }
    return s;
}

function parseInt10(raw) {
    if (typeof raw === 'number') return Number.isInteger(raw) ? raw : null;
    if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return Number(raw.trim());
    return null;
}

// Admin input (partial { KEY: value }) against the current values → { ok, values, changed } or
// { ok:false, errors: { KEY: message } }.
function validateSettings(input, current) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: { _: 'ข้อมูลไม่ถูกต้อง' } };
    const values = { ...current };
    const errors = {};
    for (const [key, raw] of Object.entries(input)) {
        const d = DEF[key];
        if (!d) {
            errors[key] = 'ไม่รู้จักค่านี้';
            continue;
        }
        const v = parseInt10(raw);
        if (v === null) errors[key] = 'ต้องเป็นจำนวนเต็ม';
        else if (!inRange(d, v)) errors[key] = `ต้องอยู่ระหว่าง ${d.min}–${d.max} ${d.unit}`;
        else values[key] = v;
    }
    if (!errors.ESCALATE_OPEN_MIN && !errors.ESCALATE_SUP_MIN && !escalationOrderOk(values)) {
        errors.ESCALATE_SUP_MIN = `ต้องมากกว่าเวลาแจ้งหัวหน้าช่าง (${values.ESCALATE_OPEN_MIN} นาที)`;
    }
    if (Object.keys(errors).length) return { ok: false, errors };
    const changed = {};
    for (const d of SETTING_DEFS) {
        if (values[d.key] !== current[d.key]) changed[d.key] = { from: current[d.key], to: values[d.key] };
    }
    return { ok: true, values, changed };
}

module.exports = { SETTING_GROUPS, SETTING_DEFS, defaultSettings, mergeSettings, validateSettings };
