// Forgotten "stop work" (B7c, user 2026-11-24). Pure.
// There are no shifts, so a technician who goes home without pressing "หยุดทำ" keeps a WorkLog
// open and inflates man-hour. Two fixes, used together:
//   1. the minute job cuts an open log at startedAt + WORKLOG_AUTO_CUT_HOURS (autoCut = true)
//   2. a Leader / Supervisor / Admin (repair.assign) shortens a log's end time, with a reason
// Shorten only: logs are open only while IN_PROGRESS and never overlap per person (B7), so a
// shorter end can't break either rule — a longer one could. Worked longer than the cut? Start again.
const P = require('./repairPolicy');

const HOUR = 3600 * 1000;
const NOTE_MAX = 200;

const autoCutAt = (log, hours) => new Date(log.startedAt.getTime() + hours * HOUR);
const autoCutDue = (log, now, hours) => !log.endedAt && now.getTime() >= autoCutAt(log, hours).getTime();

const canEditWorkLogs = (actor) => (actor.permissions ?? []).includes('repair.assign');

// body { endedAt, note } → { ok, value: { endedAt: Date, note } } | { ok: false, message }
function validateEndEdit(log, body, now) {
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (!note) return { ok: false, message: 'กรุณาระบุเหตุผลที่แก้เวลา' };
    if (note.length > NOTE_MAX) return { ok: false, message: `เหตุผลต้องไม่เกิน ${NOTE_MAX} ตัวอักษร` };

    let end = body.endedAt ? new Date(body.endedAt) : null;
    if (!end || Number.isNaN(end.getTime())) return { ok: false, message: 'กรุณาระบุเวลาสิ้นสุด' };
    if (!log.endedAt) {
        if (end.getTime() > now.getTime() + P.CLOCK_SKEW_MS) return { ok: false, message: 'เวลาสิ้นสุดต้องไม่เกินเวลาปัจจุบัน' };
        if (end > now) end = now;
    } else if (end.getTime() >= log.endedAt.getTime()) {
        return { ok: false, message: 'แก้ได้เฉพาะให้เวลาสิ้นสุดเร็วขึ้น (ทำงานต่อจริงให้กดเริ่มทำใหม่)' };
    }
    if (end.getTime() <= log.startedAt.getTime()) return { ok: false, message: 'เวลาสิ้นสุดต้องหลังเวลาเริ่ม' };
    return { ok: true, value: { endedAt: end, note } };
}

module.exports = { autoCutAt, autoCutDue, canEditWorkLogs, validateEndEdit, NOTE_MAX };
