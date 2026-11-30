// Downtime of a repair request (B6, spec §8.1/§8.3) — DB side around workCalendar.netDowntime.
// Span = stoppedAt → lastDoneAt (the LATEST DONE: time between a DONE and its rework counts —
// the machine was still down). downtimeNetMin is a cache; recompute it whenever the calendar
// of a day inside the span changes.
const { netDowntime, opDate, opDayStartUtc } = require('./workCalendar'); // B17: days run 07:00 → 07:00
const { loadCalendar } = require('./calendarData');
const { logAudit } = require('./auditLog');

// { grossMin, netMin, deducted } for stoppedAt → end (lastDoneAt, or `now` while still open).
async function computeDowntime(client, r, now = new Date()) {
    const end = r.lastDoneAt ?? now;
    const cal = await loadCalendar(client, { lineId: r.lineId, from: opDate(r.stoppedAt), to: opDate(end) });
    return netDowntime(r.stoppedAt, end, cal);
}

// Calendar days from..to ('YYYY-MM-DD', inclusive) changed → refresh downtimeNetMin of every
// finished-at-least-once request whose span touches them. Run inside the calendar write's
// transaction (tx) so the cache never disagrees with the calendar. Returns how many changed.
// lineId = only that line's requests (a line exception changed); omit for company-wide changes.
async function recomputeRange(tx, { from, to, lineId = null, actorId = null, reason }) {
    const rangeStart = new Date(opDayStartUtc(from));
    const rangeEnd = new Date(opDayStartUtc(to) + 24 * 3600 * 1000);
    const rows = await tx.repairRequest.findMany({
        where: { lastDoneAt: { gt: rangeStart }, stoppedAt: { lt: rangeEnd }, ...(lineId ? { lineId } : {}) }, // gt also excludes null
        select: { id: true, lineId: true, stoppedAt: true, lastDoneAt: true, downtimeNetMin: true },
    });
    let changed = 0;
    for (const r of rows) {
        const { netMin } = await computeDowntime(tx, r);
        if (netMin === r.downtimeNetMin) continue;
        await tx.repairRequest.update({ where: { id: r.id }, data: { downtimeNetMin: netMin } });
        await logAudit(tx, { entityType: 'RepairRequest', entityId: r.id, action: 'update', actorId, changes: { downtimeNetMin: { from: r.downtimeNetMin, to: netMin }, reason } });
        changed++;
    }
    return changed;
}

module.exports = { computeDowntime, recomputeRange };
