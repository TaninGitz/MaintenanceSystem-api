const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateName } = require('../utils/masterInput');

// รุ่นเครื่อง (B14a, spec §5.1 MachineModel). Read = signed in (machine form, filters); write =
// master.manage. name is plain unique (never reused); deactivate instead of delete — machines keep
// pointing at it. Component templates per model: B14b.
const NAME_MAX = 100;
const DUPLICATE = 'ชื่อรุ่นนี้มีอยู่แล้ว (รวมรุ่นที่ปิดใช้งาน)';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';

module.exports = {
    // ?includeInactive=1 · machineCount = machines of this model (any status)
    list: async (req, res) => {
        try {
            const rows = await prisma.machineModel.findMany({
                where: req.query.includeInactive === '1' ? {} : { status: 'use' },
                orderBy: { name: 'asc' },
                include: { _count: { select: { machines: true, templates: { where: { status: 'use' } } } } },
            });
            // templateCount = active template nodes (B14b)
            return res.send({ results: rows.map(({ _count, ...m }) => ({ ...m, machineCount: _count.machines, templateCount: _count.templates })) });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    create: async (req, res) => {
        try {
            const input = validateName(req.body, NAME_MAX);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const created = await prisma.machineModel.create({ data: { name: input.value.name, status: 'use' } });
            await logAudit(prisma, { entityType: 'MachineModel', entityId: created.id, action: 'create', actorId: req.user?.sub, after: { name: created.name, status: created.status } });
            return res.send({ message: 'success', result: { id: created.id } });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // body { id, name, updatedAt? } — rename (any status)
    update: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            if (!id) return res.status(400).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const input = validateName(req.body, NAME_MAX);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const before = await prisma.machineModel.findUnique({ where: { id } });
            if (!before) return res.status(404).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const { updatedAt } = req.body;
            const r = await prisma.machineModel.updateMany({ where: { id, ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) }, data: { name: input.value.name } });
            if (r.count === 0) return res.status(409).send({ message: STALE });
            if (before.name !== input.value.name) {
                await logAudit(prisma, { entityType: 'MachineModel', entityId: id, action: 'update', actorId: req.user?.sub, changes: { name: { from: before.name, to: input.value.name } } });
            }
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // body { id, active: boolean } — machines keep the model; it just can't be picked for new ones
    setStatus: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            const to = req.body.active === true ? 'use' : req.body.active === false ? 'inactive' : null;
            if (!id || !to) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const from = to === 'use' ? 'inactive' : 'use';
            const r = await prisma.machineModel.updateMany({ where: { id, status: from }, data: { status: to } });
            if (r.count === 0) return res.status(409).send({ message: STALE });
            await logAudit(prisma, { entityType: 'MachineModel', entityId: id, action: 'update', actorId: req.user?.sub, changes: { status: { from, to } } });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
