// Writes notifications (B10). The rules of who hears about what are utils/notifyRules (pure);
// this turns their recipient specs into active user ids, leaves the actor out (you don't need a
// ping about your own click), keeps one row per user per call, and inserts them in the caller's
// transaction — a notification exists only if the change it describes committed.

const ACTIVE_ROLE = (names) => ({ status: 'use', roles: { some: { role: { status: 'use', name: { in: names } } } } });

async function resolve(tx, to) {
    if (to.userIds) {
        const ids = to.userIds.filter((x) => x != null);
        if (!ids.length) return [];
        return (await tx.user.findMany({ where: { id: { in: ids }, status: 'use' }, select: { id: true } })).map((u) => u.id);
    }
    if (to.roles) return (await tx.user.findMany({ where: ACTIVE_ROLE(to.roles), select: { id: true } })).map((u) => u.id);
    // B25: line leads of that department = home department OR looking after it
    if (to.deptLeads != null) {
        const ofDept = { OR: [{ departmentId: to.deptLeads }, { extraDepartments: { some: { departmentId: to.deptLeads } } }] };
        return (await tx.user.findMany({ where: { ...ACTIVE_ROLE(['REQUESTER_LEAD']), ...ofDept }, select: { id: true } })).map((u) => u.id);
    }
    return [];
}

// specs = [{ to, type, title, body, sound }] → rows. actorId null = system (jobs) — nobody skipped.
async function notify(tx, specs, { requestId = null, actorId = null } = {}) {
    const seen = new Set();
    const rows = [];
    for (const s of specs) {
        for (const userId of await resolve(tx, s.to)) {
            if (userId === actorId || seen.has(userId)) continue;
            seen.add(userId);
            rows.push({ userId, requestId, type: s.type, title: s.title.slice(0, 200), body: s.body ? String(s.body).slice(0, 1000) : null, sound: !!s.sound });
        }
    }
    if (rows.length) await tx.notification.createMany({ data: rows });
    return rows.length;
}

module.exports = { notify };
