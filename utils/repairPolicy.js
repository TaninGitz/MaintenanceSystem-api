// Repair request constants (B6). The values the spec marks "ตั้งค่าได้" (escalation, auto-close,
// reminder, response target, repeat failures, WorkLog cut, stoppedAt back limit) moved to system
// settings in B12d — utils/settingDefs + utils/settings.load(). Only fixed rules stay here.
module.exports = {
    STATUSES: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'DONE', 'REWORK', 'CLOSED', 'CANCELLED'],
    ACTIVE_STATUSES: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'DONE', 'REWORK'], // not CLOSED / CANCELLED
    IMPACTS: ['LINE_STOP', 'ABNORMAL', 'QUALITY', 'MODIFY'], // เครื่องหยุด / เดินได้แต่ผิดปกติ / กระทบคุณภาพ / Job modify (B30 — ติดตั้งอุปกรณ์เสริม ไม่คิด Breakdown)
    PRIORITIES: ['NORMAL', 'HIGH', 'URGENT'], // ปกติ / สูง / ด่วน (spec §15 #5)
    CLOCK_SKEW_MS: 2 * 60 * 1000, // a device clock this far ahead is treated as "now"
    MAX_PHOTOS_PER_STAGE: 5,
    TEXT_OTHER_MAX: 200, // "อื่นๆ" free text for symptom / cause / action
    TEXT_LONG_MAX: 1000, // detail, prevention, reasons
};
