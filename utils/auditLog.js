const { diffFields } = require('./auditDiff');

// Single write path for every AuditLog insert — keeps the row shape consistent everywhere it's
// called from. `client` is either the prisma singleton (utils/prismaClient) for a standalone
// write, or the `tx` callback param when the caller is already inside a prisma.$transaction —
// passing tx means the audit row only survives if the whole transaction commits.
//
// Two calling conventions:
//  - { before, after }: diffFields(before, after, ignoreFields) computes changes. before=null
//    (create) logs the created row's fields verbatim (minus ignoreFields) — nothing to diff.
//  - { changes }: caller already built the changes object by hand (state transitions, or joins
//    that aren't a single model row such as Role permission sets / User role sets).
//
// SECURITY: never pass secret fields (passwordHash, tokens) into before/after/changes. Add them
// to ignoreFields, or build `changes` by hand omitting them.
async function logAudit(client, { entityType, entityId, action, actorId, before, after, changes, ignoreFields = ['createdAt', 'updatedAt'] }) {
    let payload = changes;
    if (payload === undefined) {
        if (before && after) payload = diffFields(before, after, ignoreFields);
        else if (after) payload = Object.fromEntries(Object.entries(after).filter(([k]) => !ignoreFields.includes(k)));
        else payload = null;
    }
    return client.auditLog.create({
        data: {
            entityType,
            entityId,
            action,
            actorId: actorId ?? null,
            changes: payload && Object.keys(payload).length ? JSON.stringify(payload) : null,
        },
    });
}

module.exports = { logAudit };
