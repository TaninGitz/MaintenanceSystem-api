// Leader / supervisor board (B9, spec §10 #6). Pure.
const { sortQueue } = require('./repairQueue');

// Board columns by status (CLOSED / CANCELLED are not on the board). Queue order inside each.
const COLUMN_STATUSES = {
    open: ['OPEN'],
    working: ['ASSIGNED', 'IN_PROGRESS', 'REWORK'],
    hold: ['ON_HOLD'],
    done: ['DONE'],
};
const BOARD_STATUSES = Object.values(COLUMN_STATUSES).flat();

function boardColumns(rows) {
    return Object.fromEntries(Object.entries(COLUMN_STATUSES).map(([k, statuses]) => [k, sortQueue(rows.filter((r) => statuses.includes(r.status)))]));
}

const t = (d) => (d instanceof Date ? d.getTime() : new Date(d).getTime());

// The tiles on top. "stopped" = Line stop not repaired yet (DONE means the machine runs again);
// overdue = OPEN waiting MORE than escalateMin (spec §9 X minutes — highlight only until B10).
function boardSummary(rows, now, escalateMin) {
    const stops = rows.filter((r) => r.impact === 'LINE_STOP' && ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'REWORK'].includes(r.status));
    const open = rows.filter((r) => r.status === 'OPEN');
    const longest = stops.length ? stops.reduce((a, b) => (t(b.stoppedAt) < t(a.stoppedAt) ? b : a)).stoppedAt : null;
    return {
        stopped: { count: stops.length, longestSince: longest },
        open: { count: open.length, overdue: open.filter((r) => now.getTime() - t(r.reportedAt) > escalateMin * 60000).length },
        working: { repair: rows.filter((r) => COLUMN_STATUSES.working.includes(r.status)).length, hold: rows.filter((r) => r.status === 'ON_HOLD').length },
        done: { count: rows.filter((r) => r.status === 'DONE').length },
    };
}

// Every technician with the jobs they hold (open assignments on unfinished requests) and the
// job they are working on now (open WorkLog). Working first → most jobs → name.
function techLoad(techs, memberships, openLogs) {
    return techs
        .map((u) => {
            const mine = memberships.filter((m) => m.userId === u.id);
            const log = openLogs.find((l) => l.userId === u.id);
            return {
                user: { id: u.id, name: u.name, employeeCode: u.employeeCode },
                role: u.role,
                holding: mine.length,
                primaryCount: mine.filter((m) => m.role === 'PRIMARY').length,
                helperCount: mine.filter((m) => m.role === 'HELPER').length,
                working: log ? { requestId: log.requestId, code: log.code } : null,
            };
        })
        .sort((a, b) => (b.working ? 1 : 0) - (a.working ? 1 : 0) || b.holding - a.holding || a.user.name.localeCompare(b.user.name, 'th'));
}

module.exports = { boardColumns, boardSummary, techLoad, BOARD_STATUSES };
