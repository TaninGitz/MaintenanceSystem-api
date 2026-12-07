const prisma = require('./prismaClient');

// B19 avatars: which of these users have a photo. Never add photoPath to a user select that goes
// out in a response — it would ship the path (served by the unauthenticated /uploads).
// Shared by the repair screens and the factory layout (B35).
async function photoIdsOf(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return [];
    const rows = await prisma.user.findMany({ where: { id: { in: unique }, photoPath: { not: null } }, select: { id: true } });
    return rows.map((u) => u.id);
}

module.exports = { photoIdsOf };
