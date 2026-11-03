const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateCodeName } = require('../utils/masterInput');

// ไลน์ผลิต master (B3). Write = master.manage (SUPERVISOR + ADMIN — user decision
// 2026-11-03, lines go with the machines SUP maintains); read = any signed-in user.
// Code is unique factory-wide among active lines (filtered index).
const DUPLICATE = 'รหัสไลน์นี้มีอยู่แล้ว';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';

// Lines may only be attached to an active department.
async function activeDepartmentId(raw) {
    const departmentId = parseInt(raw);
    if (!departmentId) return null;
    const dept = await prisma.department.findFirst({ where: { id: departmentId, status: 'use' }, select: { id: true } });
    return dept?.id ?? null;
}

module.exports = {
    // ?departmentId= narrows to one department (the master screen's right-hand list).
    list: async (req, res) => {
        try {
            const departmentId = parseInt(req.query.departmentId);
            const rows = await prisma.line.findMany({
                where: { status: 'use', ...(departmentId ? { departmentId } : {}) },
                orderBy: { code: 'asc' },
                include: { department: { select: { id: true, code: true, name: true, status: true } } },
            });
            return res.send({ results: rows });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    create: async (req, res) => {
        try {
            const input = validateCodeName(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const departmentId = await activeDepartmentId(req.body.departmentId);
            if (!departmentId) return res.status(400).send({ message: 'กรุณาเลือกแผนก' });

            const created = await prisma.line.create({ data: { ...input.value, departmentId, status: 'use' } });
            await logAudit(prisma, { entityType: 'Line', entityId: created.id, action: 'create', actorId: req.user?.sub, after: created });
            return res.send({ message: 'success', result: { id: created.id } });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // A line may move to another department (re-org) — departmentId is editable.
    update: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            if (!id) return res.status(400).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const input = validateCodeName(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const departmentId = await activeDepartmentId(req.body.departmentId);
            if (!departmentId) return res.status(400).send({ message: 'กรุณาเลือกแผนก' });
            const { updatedAt } = req.body;

            const before = await prisma.line.findFirst({ where: { id, status: 'use' } });
            const result = await prisma.line.updateMany({
                where: { id, status: 'use', ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
                data: { ...input.value, departmentId },
            });
            if (result.count === 0) return res.status(409).send({ message: STALE });

            const after = await prisma.line.findFirst({ where: { id } });
            await logAudit(prisma, { entityType: 'Line', entityId: id, action: 'update', actorId: req.user?.sub, before, after });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    remove: async (req, res) => {
        try {
            const id = parseInt(req.params.id);
            const result = await prisma.line.updateMany({ where: { id, status: 'use' }, data: { status: 'delete' } });
            if (result.count === 0) return res.status(404).send({ message: 'ไม่พบไลน์นี้ หรือถูกลบไปแล้ว' });
            await logAudit(prisma, { entityType: 'Line', entityId: id, action: 'delete', actorId: req.user?.sub, changes: { status: { from: 'use', to: 'delete' } } });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
