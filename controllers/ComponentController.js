const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateName } = require('../utils/masterInput');
const { checkPlacement, descendantIds, copyPlan } = require('../utils/componentTree');

// Component tree per machine (B4b, spec §5.1). Write = master.manage; read = any signed-in
// user (request form picks a component). Tree rules (≤ 3 levels, no cycles, same machine,
// active parent) live in utils/componentTree. Never deleted — deactivating a node also
// deactivates everything under it (user decision 2026-11-03); reactivating is per node.
const NAME_MAX = 100;
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const TREE_SELECT = { id: true, machineId: true, parentId: true, name: true, componentTypeId: true, status: true };

const machineNodes = (machineId) => prisma.component.findMany({ where: { machineId }, select: TREE_SELECT });
const optInt = (v) => (v === null || v === undefined || v === '' ? null : parseInt(v));

// A type must be active — except keeping the one a component already has (it may have
// been deleted since, and the user only renamed the component).
async function typeAllowed(componentTypeId, keepId = null) {
    if (componentTypeId == null || componentTypeId === keepId) return true;
    return !!(await prisma.componentType.findFirst({ where: { id: componentTypeId, status: 'use' }, select: { id: true } }));
}

module.exports = {
    // ?machineId= — every status; the UI greys out inactive ones (history still shows them).
    list: async (req, res) => {
        try {
            const machineId = parseInt(req.query.machineId);
            if (!machineId) return res.status(400).send({ message: 'กรุณาระบุเครื่องจักร' });
            const rows = await prisma.component.findMany({
                where: { machineId },
                orderBy: [{ name: 'asc' }],
                include: { componentType: { select: { id: true, name: true, status: true } } },
            });
            return res.send({ results: rows });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    create: async (req, res) => {
        try {
            const machineId = parseInt(req.body.machineId);
            const machine = machineId ? await prisma.machine.findUnique({ where: { id: machineId } }) : null;
            if (!machine) return res.status(400).send({ message: 'ไม่พบเครื่องจักร' });
            const input = validateName(req.body, NAME_MAX);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const parentId = optInt(req.body.parentId);
            const componentTypeId = optInt(req.body.componentTypeId);
            if (!(await typeAllowed(componentTypeId))) return res.status(400).send({ message: 'ไม่พบประเภท Component' });

            const place = checkPlacement(await machineNodes(machineId), { machineId, nodeId: null, parentId });
            if (!place.ok) return res.status(400).send({ message: place.message });

            const created = await prisma.component.create({ data: { machineId, parentId, componentTypeId, ...input.value, status: 'use' } });
            await logAudit(prisma, { entityType: 'Component', entityId: created.id, action: 'create', actorId: req.user?.sub, after: created });
            return res.send({ message: 'success', result: { id: created.id } });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // Rename / retype / move under another parent of the same machine.
    update: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            const before = id ? await prisma.component.findUnique({ where: { id } }) : null;
            if (!before) return res.status(400).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const input = validateName(req.body, NAME_MAX);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const parentId = optInt(req.body.parentId);
            const componentTypeId = optInt(req.body.componentTypeId);
            if (!(await typeAllowed(componentTypeId, before.componentTypeId))) return res.status(400).send({ message: 'ไม่พบประเภท Component' });

            if (parentId !== before.parentId) {
                const place = checkPlacement(await machineNodes(before.machineId), { machineId: before.machineId, nodeId: id, parentId });
                if (!place.ok) return res.status(400).send({ message: place.message });
            }

            const { updatedAt } = req.body;
            const result = await prisma.component.updateMany({
                where: { id, ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
                data: { ...input.value, parentId, componentTypeId },
            });
            if (result.count === 0) return res.status(409).send({ message: STALE });
            const after = await prisma.component.findUnique({ where: { id } });
            await logAudit(prisma, { entityType: 'Component', entityId: id, action: 'update', actorId: req.user?.sub, before, after });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // body { id, active }. Off → the node AND its active descendants (one transaction, audited
    // per node). On → only this node, and only if its parent is active.
    setStatus: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            const active = req.body.active;
            const node = id ? await prisma.component.findUnique({ where: { id } }) : null;
            if (!node || typeof active !== 'boolean') return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const actorId = req.user?.sub;

            if (active) {
                if (node.parentId) {
                    const parent = await prisma.component.findUnique({ where: { id: node.parentId } });
                    if (parent?.status !== 'use') return res.status(400).send({ message: 'ต้องเปิดใช้งาน Component แม่ก่อน' });
                }
                const r = await prisma.component.updateMany({ where: { id, status: 'inactive' }, data: { status: 'use' } });
                if (r.count === 0) return res.status(409).send({ message: STALE });
                await logAudit(prisma, { entityType: 'Component', entityId: id, action: 'update', actorId, changes: { status: { from: 'inactive', to: 'use' } } });
                return res.send({ message: 'success', result: { changed: 1 } });
            }

            const nodes = await machineNodes(node.machineId);
            const ids = [id, ...descendantIds(nodes, id)].filter((x) => nodes.find((n) => n.id === x)?.status === 'use');
            if (!ids.includes(id)) return res.status(409).send({ message: STALE });
            await prisma.$transaction(async (tx) => {
                const r = await tx.component.updateMany({ where: { id: { in: ids }, status: 'use' }, data: { status: 'inactive' } });
                if (r.count !== ids.length) throw Object.assign(new Error(STALE), { stale: true });
                for (const cid of ids) {
                    await logAudit(tx, {
                        entityType: 'Component', entityId: cid, action: 'update', actorId,
                        changes: { status: { from: 'use', to: 'inactive' }, ...(cid === id ? {} : { reason: { from: null, to: `ปิดพร้อม Component แม่ #${id}` } }) },
                    });
                }
            });
            return res.send({ message: 'success', result: { changed: ids.length } });
        } catch (e) {
            if (e.stale) return res.status(409).send({ message: STALE });
            return res.status(500).send({ message: e.message });
        }
    },

    // body { fromMachineId, toMachineId } — copy the source's active tree onto a machine that
    // has no components yet (a quick start until per-model templates in Phase 2).
    copy: async (req, res) => {
        try {
            const fromMachineId = parseInt(req.body.fromMachineId);
            const toMachineId = parseInt(req.body.toMachineId);
            if (!fromMachineId || !toMachineId || fromMachineId === toMachineId) return res.status(400).send({ message: 'กรุณาเลือกเครื่องต้นทาง' });
            const target = await prisma.machine.findUnique({ where: { id: toMachineId } });
            if (!target) return res.status(400).send({ message: 'ไม่พบเครื่องจักร' });

            const plan = copyPlan(await machineNodes(fromMachineId));
            if (!plan.length) return res.status(400).send({ message: 'เครื่องต้นทางยังไม่มี Component ที่ใช้งานอยู่' });

            const copied = await prisma.$transaction(async (tx) => {
                // Two simultaneous copies must not both see "empty": take the target machine's row
                // lock first (no-op UPDATE) so the second waits, then counts the first's rows.
                await tx.$executeRaw`UPDATE machines SET status = status WHERE id = ${toMachineId}`;
                if ((await tx.component.count({ where: { machineId: toMachineId } })) > 0) return null;
                const newId = new Map();
                for (const p of plan) {
                    const row = await tx.component.create({
                        data: { machineId: toMachineId, parentId: p.sourceParentId ? newId.get(p.sourceParentId) : null, name: p.name, componentTypeId: p.componentTypeId, status: 'use' },
                    });
                    newId.set(p.sourceId, row.id);
                }
                await logAudit(tx, {
                    entityType: 'Machine', entityId: toMachineId, action: 'update', actorId: req.user?.sub,
                    changes: { components: { from: 0, to: plan.length }, copiedFromMachineId: { from: null, to: fromMachineId } },
                });
                return plan.length;
            });
            if (copied === null) return res.status(400).send({ message: 'คัดลอกได้เฉพาะเครื่องที่ยังไม่มี Component' });
            return res.send({ message: 'success', result: { copied } });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
