const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateName } = require('../utils/masterInput');

// ประเภท Component master (B4b) — Valve, Motor, Cylinder ... Write = master.manage; read =
// any signed-in user. Soft delete (name reusable via filtered index); components keep
// pointing at a deleted type (shown "(ลบแล้ว)").
const DUPLICATE = 'ชื่อประเภทนี้มีอยู่แล้ว';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const NAME_MAX = 50;

module.exports = {
    list: async (req, res) => {
        try {
            const rows = await prisma.componentType.findMany({
                where: { status: 'use' },
                orderBy: { name: 'asc' },
                include: { _count: { select: { components: { where: { status: 'use' } } } } },
            });
            return res.send({ results: rows.map(({ _count, ...t }) => ({ ...t, componentCount: _count.components })) });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    create: async (req, res) => {
        try {
            const input = validateName(req.body, NAME_MAX);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const created = await prisma.componentType.create({ data: { ...input.value, status: 'use' } });
            await logAudit(prisma, { entityType: 'ComponentType', entityId: created.id, action: 'create', actorId: req.user?.sub, after: created });
            return res.send({ message: 'success', result: { id: created.id } });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    update: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            if (!id) return res.status(400).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const input = validateName(req.body, NAME_MAX);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { updatedAt } = req.body;

            const before = await prisma.componentType.findFirst({ where: { id, status: 'use' } });
            const result = await prisma.componentType.updateMany({
                where: { id, status: 'use', ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
                data: input.value,
            });
            if (result.count === 0) return res.status(409).send({ message: STALE });
            const after = await prisma.componentType.findFirst({ where: { id } });
            await logAudit(prisma, { entityType: 'ComponentType', entityId: id, action: 'update', actorId: req.user?.sub, before, after });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    remove: async (req, res) => {
        try {
            const id = parseInt(req.params.id);
            const result = await prisma.componentType.updateMany({ where: { id, status: 'use' }, data: { status: 'delete' } });
            if (result.count === 0) return res.status(404).send({ message: 'ไม่พบประเภทนี้ หรือถูกลบไปแล้ว' });
            await logAudit(prisma, { entityType: 'ComponentType', entityId: id, action: 'delete', actorId: req.user?.sub, changes: { status: { from: 'use', to: 'delete' } } });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
