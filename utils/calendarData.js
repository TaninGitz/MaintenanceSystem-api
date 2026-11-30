// DB side of the working calendar (B5): loads the `cal` object utils/workCalendar expects.
// One loader for the month view now and for downtimeNetMin in B6 (+ recompute when a past
// day is edited) — keep calendar reads here so every caller sees the same rules.
const toDateStr = (d) => d.toISOString().slice(0, 10); // @db.Date comes back as UTC midnight
const toDbDate = (s) => new Date(`${s}T00:00:00Z`);
const rangeOf = (r) => (r.startMin != null && r.endMin != null ? [r.startMin, r.endMin] : null);

// from/to = 'YYYY-MM-DD' local dates (inclusive). lineId null = factory default view (no line
// exceptions); with a lineId the line's exceptions (B5b) are loaded too.
async function loadCalendar(client, { lineId = null, from, to }) {
    const years = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) years.push(y);
    const [weekly, holidays, exceptions] = await Promise.all([
        client.weeklyOffDay.findMany({
            where: { year: { in: years }, OR: [{ lineId: null }, ...(lineId ? [{ lineId }] : [])] },
            select: { year: true, lineId: true, weekdays: true, partial: true },
        }),
        client.companyHoliday.findMany({
            where: { status: 'use', date: { gte: toDbDate(from), lte: toDbDate(to) } },
            select: { date: true, name: true, startMin: true, endMin: true },
        }),
        lineId
            ? client.lineCalendarException.findMany({
                  where: { lineId, status: 'use', date: { gte: toDbDate(from), lte: toDbDate(to) } },
                  select: { date: true, kind: true, reason: true, startMin: true, endMin: true },
              })
            : [],
    ]);
    return {
        lineId,
        weekly,
        // B15: range = [startMin, endMin] or null (whole day)
        holidays: Object.fromEntries(holidays.map((h) => [toDateStr(h.date), { name: h.name, range: rangeOf(h) }])),
        exceptions: Object.fromEntries(exceptions.map((e) => [toDateStr(e.date), { kind: e.kind, reason: e.reason, range: rangeOf(e) }])),
    };
}

module.exports = { loadCalendar, toDateStr, toDbDate };
