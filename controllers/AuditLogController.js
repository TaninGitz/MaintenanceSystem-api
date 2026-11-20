const prisma = require('../utils/prismaClient');
const { bangkokDayRange } = require('../utils/dateRange');

// Read side of the audit trail. Writes go through utils/auditLog.js from each controller.
// Gate the route with requirePermission('audit.view') (seeded in prisma/seed.js).
module.exports = {
    // Filters: entityType, entityId, actorId, dateFrom/dateTo — always paginated.
    list: async (req, res) => {
        try {
            const { entityType, entityId, actorId, dateFrom, dateTo } = req.query;
            // dateFrom/dateTo = whole Bangkok days (utils/dateRange)
            const range = bangkokDayRange(dateFrom, dateTo);
            if (!range.ok) return res.status(400).send({ message: range.message });
            const where = {
                ...(entityType ? { entityType } : {}),
                ...(entityId ? { entityId: Number(entityId) } : {}),
                ...(actorId ? { actorId: Number(actorId) } : {}),
                ...(range.value ? { createdAt: range.value } : {}),
            };

            const page = Math.max(1, Number(req.query.page) || 1);
            const limit = Math.max(1, Number(req.query.limit) || 50);
            const [rows, total] = await Promise.all([
                prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
                prisma.auditLog.count({ where }),
            ]);

            // No FK relation to User (by design — see schema.prisma AuditLog comment), so
            // batch-resolve actor names manually instead of an include.
            const actorIds = [...new Set(rows.map((r) => r.actorId).filter(Boolean))];
            const actors = actorIds.length
                ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } })
                : [];
            const nameById = new Map(actors.map((a) => [a.id, a.name]));

            const results = rows.map((r) => ({
                ...r,
                actorName: r.actorId ? (nameById.get(r.actorId) || null) : null,
                changes: r.changes ? JSON.parse(r.changes) : null,
            }));

            return res.send({ results, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
