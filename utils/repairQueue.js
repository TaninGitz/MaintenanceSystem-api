// Technician queue order (B8, spec §7 "ลำดับคิว"). Pure.
// Line stop always on top → priority (URGENT > HIGH > NORMAL) → oldest report first → id.
const PRIORITY_RANK = { URGENT: 0, HIGH: 1, NORMAL: 2 };

// "งานของฉัน" = jobs that still need the technician (DONE waits for the line, not for them).
const QUEUE_MINE_STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'REWORK'];

const time = (v) => (v instanceof Date ? v.getTime() : new Date(v).getTime());

function compare(a, b) {
    return (
        (a.impact === 'LINE_STOP' ? 0 : 1) - (b.impact === 'LINE_STOP' ? 0 : 1) ||
        (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3) ||
        time(a.reportedAt) - time(b.reportedAt) ||
        a.id - b.id
    );
}

const sortQueue = (rows) => [...rows].sort(compare);

module.exports = { sortQueue, QUEUE_MINE_STATUSES };
