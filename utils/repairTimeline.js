// Detail page timing + history (B9b, spec §8 / §10 #7). Pure. Real (calendar) time — the net
// downtime that skips non-working days stays utils/repairDowntime.
//
// r    = { stoppedAt, reportedAt, firstAssignedAt, lastDoneAt, status }
// logs = RepairStatusLog rows { id, fromStatus, toStatus, at, actor, note }
// assignments = Assignment rows { userId, role, joinedAt, leftAt, user, assignedBy, assignedById }

const KIND = { OPEN: 'waiting', ASSIGNED: 'waiting', REWORK: 'waiting', IN_PROGRESS: 'repair', ON_HOLD: 'hold', DONE: 'returned' };
const ms = (d) => (d instanceof Date ? d.getTime() : new Date(d).getTime());
const byTime = (a, b) => ms(a.at) - ms(b.at) || a.id - b.id;
// Assignment rows written by one action share the API clock exactly → compare exactly. A status
// log written before B9b used the DB clock → the cancel check allows ±2 s.
const eq = (a, b) => a != null && b != null && ms(a) === ms(b);
const near = (a, b) => a != null && b != null && Math.abs(ms(a) - ms(b)) <= 2000;

// Where the request's time went: stop → report → (waiting | repair | hold | returned)* up to the
// downtime end (last DONE once DONE / CLOSED), the cancel, or now. Consecutive kinds merge.
function timeSegments(r, logs, now) {
    const sorted = [...logs].sort(byTime);
    const cancel = sorted.find((l) => l.toStatus === 'CANCELLED');
    const end = ['DONE', 'CLOSED'].includes(r.status) && r.lastDoneAt ? ms(r.lastDoneAt) : cancel ? ms(cancel.at) : ms(now);
    const out = [];
    const push = (kind, from, to) => {
        const f = Math.min(from, end);
        const t = Math.min(to, end);
        if (t <= f) return;
        const last = out[out.length - 1];
        if (last && last.kind === kind) {
            last.to = new Date(t);
            last.minutes = Math.round((t - ms(last.from)) / 60000);
        } else out.push({ kind, from: new Date(f), to: new Date(t), minutes: Math.round((t - f) / 60000) });
    };
    if (ms(r.stoppedAt) < ms(r.reportedAt)) push('before_report', ms(r.stoppedAt), ms(r.reportedAt));
    sorted.forEach((l, i) => {
        const kind = KIND[l.toStatus];
        if (!kind) return; // CLOSED / CANCELLED end the clock
        const from = i === 0 ? ms(r.reportedAt) : ms(l.at);
        push(kind, from, i + 1 < sorted.length ? ms(sorted[i + 1].at) : end);
    });
    return out;
}

// KPI row: response time (report → first taken), repair rounds (DONE count), total time on hold.
function repairTiming(r, logs, now) {
    return {
        responseMin: r.firstAssignedAt ? Math.round((ms(r.firstAssignedAt) - ms(r.reportedAt)) / 60000) : null,
        rounds: logs.filter((l) => l.toStatus === 'DONE').length,
        holdMin: timeSegments(r, logs, now)
            .filter((s) => s.kind === 'hold')
            .reduce((a, s) => a + s.minutes, 0),
    };
}

// One history: the stop, every status change (the last DONE marked as the downtime end), and
// team events the status log doesn't show — helper joins, primary changes, people leaving.
// A transfer / role change closes a row and opens another at the same instant: shown once.
function buildTimeline(r, logs, assignments) {
    const sorted = [...logs].sort(byTime);
    const cancelAt = sorted.find((l) => l.toStatus === 'CANCELLED')?.at;
    const dones = sorted.filter((l) => l.toStatus === 'DONE');
    const endId = ['DONE', 'CLOSED'].includes(r.status) && dones.length ? dones[dones.length - 1].id : null;

    const events = [{ kind: 'stopped', at: r.stoppedAt, backdatedMin: Math.max(0, Math.round((ms(r.reportedAt) - ms(r.stoppedAt)) / 60000)) }];
    for (const l of sorted) events.push({ kind: 'status', id: l.id, at: l.at, fromStatus: l.fromStatus, toStatus: l.toStatus, actor: l.actor, note: l.note, downtimeEnd: l.id === endId });

    const rows = [...assignments].sort((a, b) => ms(a.joinedAt) - ms(b.joinedAt));
    const firstPrimary = rows.find((x) => x.role === 'PRIMARY');
    for (const x of rows) {
        const reshuffledIn = rows.some((y) => y !== x && y.userId === x.userId && eq(y.leftAt, x.joinedAt));
        if (x !== firstPrimary && x.role === 'PRIMARY') {
            const prev = rows.find((y) => y !== x && y.role === 'PRIMARY' && eq(y.leftAt, x.joinedAt));
            const kept = !!prev && rows.some((y) => y.userId === prev.userId && y.role === 'HELPER' && eq(y.joinedAt, x.joinedAt));
            events.push({ kind: 'primary', at: x.joinedAt, user: x.user, from: prev?.user ?? null, by: x.assignedBy, keptAsHelper: kept });
        } else if (x.role === 'HELPER' && !reshuffledIn) {
            events.push({ kind: 'helper', at: x.joinedAt, user: x.user, by: x.assignedById !== x.userId ? x.assignedBy : null });
        }
        if (x.leftAt) {
            const reshuffledOut = rows.some((y) => y !== x && y.userId === x.userId && eq(y.joinedAt, x.leftAt));
            const replaced = x.role === 'PRIMARY' && rows.some((y) => y !== x && y.role === 'PRIMARY' && eq(y.joinedAt, x.leftAt));
            if (!reshuffledOut && !replaced && !near(cancelAt, x.leftAt)) events.push({ kind: 'left', at: x.leftAt, user: x.user });
        }
    }
    const rank = { stopped: 0, status: 1 };
    return events.sort((a, b) => ms(a.at) - ms(b.at) || (rank[a.kind] ?? 2) - (rank[b.kind] ?? 2));
}

module.exports = { timeSegments, repairTiming, buildTimeline };
