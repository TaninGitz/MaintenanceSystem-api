// Who works a repair and for how long (B7, spec §7–§8). Pure.
//
// assignment = { userId, role: 'PRIMARY'|'HELPER', joinedAt, leftAt, user }
// workLog    = { userId, startedAt, endedAt }   (endedAt null = still working — runs to `now`)

// Man-hour = sum of every WorkLog in real time (spec §8: not reduced by holidays). Floored per
// person; the total is the sum of the shown per-person values so the card always adds up.
function manMinutes(logs, now) {
    const ms = {};
    for (const l of logs) {
        const end = (l.endedAt ?? now).getTime();
        ms[l.userId] = (ms[l.userId] ?? 0) + Math.max(0, end - l.startedAt.getTime());
    }
    const byUser = Object.fromEntries(Object.entries(ms).map(([id, v]) => [id, Math.floor(v / 60000)]));
    return { byUser, totalMin: Object.values(byUser).reduce((a, b) => a + b, 0) };
}

// One row per person who was ever on the job: current primary, helpers (by join time), then
// people who left. role = current role (null once they left).
function buildTeam(assignments, logs, now) {
    const { byUser } = manMinutes(logs, now);
    const working = new Set(logs.filter((l) => !l.endedAt).map((l) => l.userId));
    const byId = new Map();
    const sorted = [...assignments].sort((a, b) => a.joinedAt - b.joinedAt);
    for (const a of sorted) {
        const prev = byId.get(a.userId);
        const active = !a.leftAt;
        if (prev?.active && !active) continue; // an older closed row never hides the current one
        byId.set(a.userId, { user: a.user, role: active ? a.role : null, active, joinedAt: a.joinedAt, working: working.has(a.userId), manMin: byUser[a.userId] ?? 0 });
    }
    const rank = (m) => (m.role === 'PRIMARY' ? 0 : m.active ? 1 : 2);
    return [...byId.values()].sort((a, b) => rank(a) - rank(b) || a.joinedAt - b.joinedAt).map(({ joinedAt, ...m }) => m);
}

// Changing the primary (assign). keepOld = the old primary stays on as a helper; otherwise it is a
// transfer (they leave, their time stops — history and man-hour stay). Promoting a helper closes
// their helper row so one person has one open assignment.
function planPrimaryChange({ primaryId, memberIds, newId, keepOld }) {
    if (newId === primaryId) return { ok: false, message: 'ช่างคนนี้เป็นช่างหลักอยู่แล้ว' };
    const closeUserIds = [];
    if (primaryId) closeUserIds.push(primaryId);
    if (memberIds.includes(newId)) closeUserIds.push(newId);
    const create = [{ userId: newId, role: 'PRIMARY' }];
    if (primaryId && keepOld) create.push({ userId: primaryId, role: 'HELPER' });
    return { ok: true, value: { closeUserIds, create, stopWorkUserIds: primaryId && !keepOld ? [primaryId] : [] } };
}

module.exports = { manMinutes, buildTeam, planPrimaryChange };
