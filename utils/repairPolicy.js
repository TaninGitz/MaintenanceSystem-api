// Repair request constants (B6). Values the spec marks "ตั้งค่าได้" live here until
// SystemSetting arrives in B12 — change them in this one place.
module.exports = {
    STATUSES: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'DONE', 'REWORK', 'CLOSED', 'CANCELLED'],
    ACTIVE_STATUSES: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'DONE', 'REWORK'], // not CLOSED / CANCELLED
    IMPACTS: ['LINE_STOP', 'ABNORMAL', 'QUALITY'], // เครื่องหยุด / เดินได้แต่ผิดปกติ / กระทบคุณภาพ
    PRIORITIES: ['NORMAL', 'HIGH', 'URGENT'], // ปกติ / สูง / ด่วน (spec §15 #5)
    STOPPED_AT_MAX_BACK_HOURS: 12, // spec §8.2 / §15 #3
    CLOCK_SKEW_MS: 2 * 60 * 1000, // a device clock this far ahead is treated as "now"
    MAX_PHOTOS_PER_STAGE: 5,
    TEXT_OTHER_MAX: 200, // "อื่นๆ" free text for symptom / cause / action
    TEXT_LONG_MAX: 1000, // detail, prevention, reasons
    // B10 (spec §15 decided by the user 2026-11-21: the proposed values)
    ESCALATE_OPEN_MIN: 10, // §9.3 X — OPEN longer → leader (board highlight too); Line stop → supervisor at once
    ESCALATE_SUP_MIN: 20, // §9.3 Y — OPEN longer → supervisor
    AUTO_CLOSE_WORK_HOURS: 12, // §6.2 / §15 #2 — DONE without rework for this much WORKING time (§15 #11) → CLOSED
    CONFIRM_REMIND_HOURS: 2, // §9.2 — DONE waiting this long → remind REQ_LEAD, again every interval
    // B11 (user 2026-11-23): report "Response เกินเป้า" = taken more than this after reporting, every impact
    RESPONSE_TARGET_MIN: 10,
    // B7c (user 2026-11-24): a WorkLog open this long = forgotten "stop" → the job ends it at startedAt + this
    WORKLOG_AUTO_CUT_HOURS: 8,
    // B11-later (user 2026-11-24, spec §11): machine › component failing this often in one month = "เสียซ้ำ"
    REPEAT_FAILURE_MIN: 3,
};
