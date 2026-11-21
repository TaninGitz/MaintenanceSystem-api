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
    ESCALATE_OPEN_MIN: 10, // spec §9 / §15 #1 X (still open) — B9 board highlights OPEN waiting longer; B10 notifies
};
