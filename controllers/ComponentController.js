const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateName } = require('../utils/masterInput');
const { checkPlacement, descendantIds } = require('../utils/componentTree');
const { TREE_STORES, treeNodes, copyTree } = require('../utils/componentCopy');

// Component trees (B4b, spec §5.1) — per machine, and since B14b per machine model (the template a
// new machine starts from). One set of handlers for both (makeTreeHandlers): write = master.manage;
// read = any signed-in user. Tree rules (≤ 3 levels, no cycles, same owner, active parent) live in
// utils/componentTree. Never deleted — deactivating a node also deactivates everything under it (user
// decision 2026-11-03); reactivating is per node. Editing a template never touches machines (B14b).
const NAME_MAX = 100;
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const optInt = (v) => (v === null || v === undefined || v === '' ? null : parseInt(v));

// A type must be active — except keeping the one a node already has (it may have been deleted
// since, and the user only renamed the node).
async function typeAllowed(componentTypeId, keepId = null) {
    if (componentTypeId == null || componentTypeId === keepId) return true;
    return !!(await prisma.componentType.findFirst({ where: { id: componentTypeId, status: 'use' }, select: { id: true } }));
}

// store = TREE_STORES.component | .template; owner = how to find / name the owner of the tree.
function makeTreeHandlers(store, owner) {
    const table = () => prisma[store.table];
    const nodesOf = (ownerId) => treeNodes(prisma, store, ownerId);
    return {
        // ?machineId= / ?modelId= — every status; the UI greys out inactive ones.
        list: async (req, res) => {
            try {
                const ownerId = parseInt(req.query[store.owner]);
                if (!ownerId) return res.status(400).send({ message: owner.required });
                const rows = await table().findMany({
                    where: { [store.owner]: ownerId },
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
                const ownerId = parseInt(req.body[store.owner]);
                if (!ownerId || !(await owner.exists(ownerId))) return res.status(400).send({ message: owner.missing });
                const input = validateName(req.body, NAME_MAX);
                if (!input.ok) return res.status(400).send({ message: input.message });
                const parentId = optInt(req.body.parentId);
                const componentTypeId = optInt(req.body.componentTypeId);
                if (!(await typeAllowed(componentTypeId))) return res.status(400).send({ message: 'ไม่พบประเภท Component' });

                const place = checkPlacement(await nodesOf(ownerId), { machineId: ownerId, nodeId: null, parentId });
                if (!place.ok) return res.status(400).send({ message: place.message });

                const created = await table().create({ data: { [store.owner]: ownerId, parentId, componentTypeId, ...input.value, status: 'use' } });
                await logAudit(prisma, { entityType: store.entityType, entityId: created.id, action: 'create', actorId: req.user?.sub, after: created });
                return res.send({ message: 'success', result: { id: created.id } });
            } catch (e) {
                return res.status(500).send({ message: e.message });
            }
        },

        // Rename / retype / move under another parent of the same owner.
        update: async (req, res) => {
            try {
                const id = parseInt(req.body.id);
                const before = id ? await table().findUnique({ where: { id } }) : null;
                if (!before) return res.status(400).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
                const input = validateName(req.body, NAME_MAX);
                if (!input.ok) return res.status(400).send({ message: input.message });
                const parentId = optInt(req.body.parentId);
                const componentTypeId = optInt(req.body.componentTypeId);
                if (!(await typeAllowed(componentTypeId, before.componentTypeId))) return res.status(400).send({ message: 'ไม่พบประเภท Component' });

                if (parentId !== before.parentId) {
                    const ownerId = before[store.owner];
                    const place = checkPlacement(await nodesOf(ownerId), { machineId: ownerId, nodeId: id, parentId });
                    if (!place.ok) return res.status(400).send({ message: place.message });
                }

                const { updatedAt } = req.body;
                const result = await table().updateMany({
                    where: { id, ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
                    data: { ...input.value, parentId, componentTypeId },
                });
                if (result.count === 0) return res.status(409).send({ message: STALE });
                const after = await table().findUnique({ where: { id } });
                await logAudit(prisma, { entityType: store.entityType, entityId: id, action: 'update', actorId: req.user?.sub, before, after });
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
                const node = id ? await table().findUnique({ where: { id } }) : null;
                if (!node || typeof active !== 'boolean') return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
                const actorId = req.user?.sub;

                if (active) {
                    if (node.parentId) {
                        const parent = await table().findUnique({ where: { id: node.parentId } });
                        if (parent?.status !== 'use') return res.status(400).send({ message: 'ต้องเปิดใช้งาน Component แม่ก่อน' });
                    }
                    const r = await table().updateMany({ where: { id, status: 'inactive' }, data: { status: 'use' } });
                    if (r.count === 0) return res.status(409).send({ message: STALE });
                    await logAudit(prisma, { entityType: store.entityType, entityId: id, action: 'update', actorId, changes: { status: { from: 'inactive', to: 'use' } } });
                    return res.send({ message: 'success', result: { changed: 1 } });
                }

                const nodes = await nodesOf(node[store.owner]);
                const ids = [id, ...descendantIds(nodes, id)].filter((x) => nodes.find((n) => n.id === x)?.status === 'use');
                if (!ids.includes(id)) return res.status(409).send({ message: STALE });
                await prisma.$transaction(async (tx) => {
                    const r = await tx[store.table].updateMany({ where: { id: { in: ids }, status: 'use' }, data: { status: 'inactive' } });
                    if (r.count !== ids.length) throw Object.assign(new Error(STALE), { stale: true });
                    for (const cid of ids) {
                        await logAudit(tx, {
                            entityType: store.entityType, entityId: cid, action: 'update', actorId,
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
    };
}

const machineExists = async (id) => !!(await prisma.machine.findUnique({ where: { id }, select: { id: true } }));
const modelExists = async (id) => !!(await prisma.machineModel.findUnique({ where: { id }, select: { id: true } }));

const componentHandlers = makeTreeHandlers(TREE_STORES.component, { required: 'กรุณาระบุเครื่องจักร', missing: 'ไม่พบเครื่องจักร', exists: machineExists });
const templateHandlers = makeTreeHandlers(TREE_STORES.template, { required: 'กรุณาระบุรุ่นเครื่อง', missing: 'ไม่พบรุ่นเครื่อง', exists: modelExists });

module.exports = {
    ...componentHandlers,

    // body { toMachineId, fromMachineId | fromModelId } — seed a machine that has no components yet
    // from another machine's active tree (B4b) or from its model's template (B14b).
    copy: async (req, res) => {
        try {
            const toMachineId = parseInt(req.body.toMachineId);
            const fromMachineId = parseInt(req.body.fromMachineId) || null;
            const fromModelId = parseInt(req.body.fromModelId) || null;
            if (!toMachineId || (!fromMachineId && !fromModelId) || fromMachineId === toMachineId) return res.status(400).send({ message: 'กรุณาเลือกเครื่องต้นทาง หรือแม่แบบ' });
            if (!(await machineExists(toMachineId))) return res.status(400).send({ message: 'ไม่พบเครื่องจักร' });
            const [from, fromId] = fromModelId ? [TREE_STORES.template, fromModelId] : [TREE_STORES.component, fromMachineId];

            const copied = await prisma.$transaction(async (tx) => {
                // Two simultaneous copies must not both see "empty": take the target machine's row
                // lock first (no-op UPDATE) so the second waits, then counts the first's rows.
                await tx.$executeRaw`UPDATE machines SET status = status WHERE id = ${toMachineId}`;
                if ((await tx.component.count({ where: { machineId: toMachineId } })) > 0) return 'not-empty';
                const n = await copyTree(tx, from, fromId, TREE_STORES.component, toMachineId);
                if (!n) return 'empty-source';
                await logAudit(tx, {
                    entityType: 'Machine', entityId: toMachineId, action: 'update', actorId: req.user?.sub,
                    changes: { components: { from: 0, to: n }, ...(fromModelId ? { copiedFromModelId: { from: null, to: fromModelId } } : { copiedFromMachineId: { from: null, to: fromMachineId } }) },
                });
                return n;
            });
            if (copied === 'not-empty') return res.status(400).send({ message: 'คัดลอกได้เฉพาะเครื่องที่ยังไม่มี Component' });
            if (copied === 'empty-source') return res.status(400).send({ message: fromModelId ? 'แม่แบบของรุ่นนี้ยังไม่มี Component ที่ใช้งานอยู่' : 'เครื่องต้นทางยังไม่มี Component ที่ใช้งานอยู่' });
            return res.send({ message: 'success', result: { copied } });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // แม่แบบ Component ต่อรุ่น (B14b) — same handlers, owner = model
    template: {
        ...templateHandlers,

        // body { modelId, machineId } — start an empty template from a machine's active tree
        fromMachine: async (req, res) => {
            try {
                const modelId = parseInt(req.body.modelId);
                const machineId = parseInt(req.body.machineId);
                if (!modelId || !(await modelExists(modelId))) return res.status(400).send({ message: 'ไม่พบรุ่นเครื่อง' });
                if (!machineId || !(await machineExists(machineId))) return res.status(400).send({ message: 'ไม่พบเครื่องจักร' });
                const copied = await prisma.$transaction(async (tx) => {
                    await tx.$executeRaw`UPDATE machine_models SET status = status WHERE id = ${modelId}`; // see copy
                    if ((await tx.componentTemplate.count({ where: { modelId } })) > 0) return 'not-empty';
                    const n = await copyTree(tx, TREE_STORES.component, machineId, TREE_STORES.template, modelId);
                    if (!n) return 'empty-source';
                    await logAudit(tx, { entityType: 'MachineModel', entityId: modelId, action: 'update', actorId: req.user?.sub, changes: { templateNodes: { from: 0, to: n }, copiedFromMachineId: { from: null, to: machineId } } });
                    return n;
                });
                if (copied === 'not-empty') return res.status(400).send({ message: 'สร้างจากเครื่องได้เฉพาะแม่แบบที่ยังว่าง' });
                if (copied === 'empty-source') return res.status(400).send({ message: 'เครื่องต้นทางยังไม่มี Component ที่ใช้งานอยู่' });
                return res.send({ message: 'success', result: { copied } });
            } catch (e) {
                return res.status(500).send({ message: e.message });
            }
        },
    },
};
