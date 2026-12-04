// Line screen machine tiles (B8, spec §10 #2 "สถานะเครื่อง"). Pure.
// From a machine's requests → one tile status, most serious first:
//   STOPPED      an unfinished Line stop (incl. ON_HOLD → onHold, REWORK) — since its stoppedAt
//   ABNORMAL     another unfinished request (abnormal / quality)
//   MODIFY       only an unfinished Job modify (B30 — installing accessories, the machine is fine)
//   WAIT_CONFIRM a repair is DONE and waits for the line to confirm
//   RUNNING      nothing open
const MACHINE_STATUS = ['STOPPED', 'ABNORMAL', 'MODIFY', 'WAIT_CONFIRM', 'RUNNING'];
const UNFINISHED = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'REWORK'];

const t = (d) => (d instanceof Date ? d.getTime() : new Date(d).getTime());
const oldest = (rows) => [...rows].sort((a, b) => t(a.stoppedAt) - t(b.stoppedAt) || a.id - b.id)[0];

function machineStatus(requests) {
    const unfinished = requests.filter((r) => UNFINISHED.includes(r.status));
    const stop = oldest(unfinished.filter((r) => r.impact === 'LINE_STOP'));
    if (stop) return { status: 'STOPPED', requestId: stop.id, since: stop.stoppedAt, onHold: stop.status === 'ON_HOLD' };
    const other = oldest(unfinished.filter((r) => r.impact !== 'MODIFY'));
    if (other) return { status: 'ABNORMAL', requestId: other.id, since: other.stoppedAt, onHold: other.status === 'ON_HOLD' };
    const modify = oldest(unfinished);
    if (modify) return { status: 'MODIFY', requestId: modify.id, since: modify.stoppedAt, onHold: modify.status === 'ON_HOLD' };
    const done = oldest(requests.filter((r) => r.status === 'DONE'));
    if (done) return { status: 'WAIT_CONFIRM', requestId: done.id, since: null, onHold: false };
    return { status: 'RUNNING', requestId: null, since: null, onHold: false };
}

module.exports = { machineStatus, MACHINE_STATUS };
