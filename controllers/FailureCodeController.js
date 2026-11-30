const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { GROUPS, validateFailureCodeInput, pickOptions } = require('../utils/failureCode');
const { resolveTypeLinks, withTypes, TYPES_INCLUDE } = require('../utils/componentTypeLinks');

// Failure code master (B4c, spec §5.2). Write = master.manage; read = any signed-in user
// (repair form dropdowns in B6). No delete — deactivate. Rules: utils/failureCode.js.
const DUPLICATE = 'รหัสนี้มีอยู่แล้ว (รวมรหัสที่ปิดใช้งาน)';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const BAD_TYPE = 'ประเภท Component ไม่ถูกต้อง หรือถูกลบไปแล้ว';
const INCLUDE = TYPES_INCLUDE;
const shape = withTypes;

function auditRow(fc) {
    const { id, group, code, name, status, componentTypeIds } = shape(fc);
    return { id, group, code, name, status, componentTypeIds };
}

const resolveLinks = (requested, existingTypes) => resolveTypeLinks(prisma, requested, existingTypes);

module.exports = {
    // Master list: ?group= ?q= code/name contains ?includeInactive=1
    // Dropdown:    ?pick=1&group=SYMPTOM&componentTypeId=<id or empty> → utils/failureCode.pickOptions
    list: async (req, res) => {
        try {
            const group = GROUPS.includes(req.query.group) ? req.query.group : null;
            const q = String(req.query.q ?? '').trim();
            const pick = req.query.pick === '1';
            if (pick && !group) return res.status(400).send({ message: 'กรุณาระบุกลุ่ม' });

            const rows = await prisma.failureCode.findMany({
                where: {
                    ...(group ? { group } : {}),
                    ...(pick || req.query.includeInactive !== '1' ? { status: 'use' } : {}),
                    ...(q ? { OR: [{ code: { contains: q } }, { name: { contains: q } }] } : {}),
                },
                orderBy: { code: 'asc' },
                include: INCLUDE,
            });
            const results = rows.map(shape);
            if (!pick) return res.send({ results });
            const componentTypeId = parseInt(req.query.componentTypeId) || null;
            return res.send({ results: pickOptions(results, { group, componentTypeId }) });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    create: async (req, res) => {
        try {
            const input = validateFailureCodeInput(req.body, { create: true });
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { componentTypeIds, ...data } = input.value;
            const links = await resolveLinks(componentTypeIds);
            if (!links) return res.status(400).send({ message: BAD_TYPE });

            const created = await prisma.$transaction(async (tx) => {
                const fc = await tx.failureCode.create({
                    data: { ...data, status: 'use', componentTypes: { create: links.map((componentTypeId) => ({ componentTypeId })) } },
                    include: INCLUDE,
                });
                await logAudit(tx, { entityType: 'FailureCode', entityId: fc.id, action: 'create', actorId: req.user?.sub, after: auditRow(fc) });
                return fc;
            });
            return res.send({ message: 'success', result: { id: created.id } });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // code/name/links editable (active or not); group is fixed after create.
    update: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            if (!id) return res.status(400).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const input = validateFailureCodeInput(req.body, { create: false });
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { componentTypeIds, ...data } = input.value;
            const { updatedAt } = req.body;

            const before = await prisma.failureCode.findUnique({ where: { id }, include: INCLUDE });
            if (!before) return res.status(404).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const links = await resolveLinks(componentTypeIds, shape(before).componentTypes);
            if (!links) return res.status(400).send({ message: BAD_TYPE });

            const outcome = await prisma.$transaction(async (tx) => {
                // Optimistic lock; the row update also bumps updatedAt when only links change.
                const r = await tx.failureCode.updateMany({ where: { id, ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) }, data });
                if (r.count === 0) return 'stale';
                await tx.componentTypeFailureCode.deleteMany({ where: { failureCodeId: id } });
                if (links.length) await tx.componentTypeFailureCode.createMany({ data: links.map((componentTypeId) => ({ failureCodeId: id, componentTypeId })) });
                const after = await tx.failureCode.findUnique({ where: { id }, include: INCLUDE });
                await logAudit(tx, { entityType: 'FailureCode', entityId: id, action: 'update', actorId: req.user?.sub, before: auditRow(before), after: auditRow(after) });
                return 'ok';
            });
            if (outcome === 'stale') return res.status(409).send({ message: STALE });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // body { id, active: boolean } — deactivate instead of delete.
    setStatus: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            const to = req.body.active === true ? 'use' : req.body.active === false ? 'inactive' : null;
            if (!id || !to) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const from = to === 'use' ? 'inactive' : 'use';

            const result = await prisma.failureCode.updateMany({ where: { id, status: from }, data: { status: to } });
            if (result.count === 0) return res.status(409).send({ message: STALE });
            await logAudit(prisma, { entityType: 'FailureCode', entityId: id, action: 'update', actorId: req.user?.sub, changes: { status: { from, to } } });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
