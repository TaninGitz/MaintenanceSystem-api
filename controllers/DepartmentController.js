const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateCodeName } = require('../utils/masterInput');

// แผนก master (B3, spec §5.3). Write = user.manage (ADMIN, spec §3.1); read = any signed-in
// user (dropdowns, filters). Same conventions as the template's reference CRUD: soft delete,
// P2002 → friendly duplicate message, optimistic lock on updatedAt, audit on every write.
const DUPLICATE = 'รหัสแผนกนี้มีอยู่แล้ว';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';

module.exports = {
    // Active departments with how many active lines / users point at them — the UI shows the
    // counts and warns with them before a delete.
    list: async (req, res) => {
        try {
            const rows = await prisma.department.findMany({
                where: { status: 'use' },
                orderBy: { code: 'asc' },
                include: {
                    _count: { select: { lines: { where: { status: 'use' } }, users: { where: { status: 'use' } } } },
                },
            });
            const results = rows.map(({ _count, ...d }) => ({ ...d, lineCount: _count.lines, userCount: _count.users }));
            return res.send({ results });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    create: async (req, res) => {
        try {
            const input = validateCodeName(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });

            const created = await prisma.department.create({ data: { ...input.value, status: 'use' } });
            await logAudit(prisma, { entityType: 'Department', entityId: created.id, action: 'create', actorId: req.user?.sub, after: created });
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
            const input = validateCodeName(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { updatedAt } = req.body;

            const before = await prisma.department.findFirst({ where: { id, status: 'use' } });
            const result = await prisma.department.updateMany({
                where: { id, status: 'use', ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
                data: input.value,
            });
            if (result.count === 0) return res.status(409).send({ message: STALE });

            const after = await prisma.department.findFirst({ where: { id } });
            await logAudit(prisma, { entityType: 'Department', entityId: id, action: 'update', actorId: req.user?.sub, before, after });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // Soft delete, allowed even while in use (user decision 2026-11-03). The department's
    // active lines go with it — otherwise they'd be unreachable from the master screen.
    // Users keep their departmentId (shown as "(ลบแล้ว)" elsewhere).
    remove: async (req, res) => {
        try {
            const id = parseInt(req.params.id);
            const actorId = req.user?.sub;
            const removedLines = await prisma.$transaction(async (tx) => {
                const result = await tx.department.updateMany({ where: { id, status: 'use' }, data: { status: 'delete' } });
                if (result.count === 0) return null;
                const lines = await tx.line.findMany({ where: { departmentId: id, status: 'use' }, select: { id: true } });
                await tx.line.updateMany({ where: { departmentId: id, status: 'use' }, data: { status: 'delete' } });

                await logAudit(tx, { entityType: 'Department', entityId: id, action: 'delete', actorId, changes: { status: { from: 'use', to: 'delete' } } });
                for (const l of lines) {
                    await logAudit(tx, {
                        entityType: 'Line', entityId: l.id, action: 'delete', actorId,
                        changes: { status: { from: 'use', to: 'delete' }, reason: { from: null, to: `ลบพร้อมแผนก #${id}` } },
                    });
                }
                return lines.length;
            });
            if (removedLines === null) return res.status(404).send({ message: 'ไม่พบแผนกนี้ หรือถูกลบไปแล้ว' });
            return res.send({ message: 'success', result: { removedLines } });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
