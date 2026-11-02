// Pure field-level diff for the audit trail ("changed from X to Y"). Compares two FULL model
// rows (not partial update payloads) — callers always diff the row fetched BEFORE the write
// against the row Prisma returns AFTER the write, never a hand-built partial object. This
// sidesteps every controller's own undefined/ternary-fallback partial-update quirks, because by
// the time we diff, both sides are fully-resolved DB rows.
function diffFields(before, after, ignoreFields = []) {
    if (!before || !after) return {};
    const changes = {};
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
        if (ignoreFields.includes(key)) continue;
        const normalize = (v) => (v instanceof Date ? v.toISOString() : v);
        const b = normalize(before[key]);
        const a = normalize(after[key]);
        if (JSON.stringify(b) !== JSON.stringify(a)) {
            changes[key] = { from: before[key] ?? null, to: after[key] ?? null };
        }
    }
    return changes;
}

module.exports = { diffFields };
