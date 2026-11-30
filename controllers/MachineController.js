const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateMachineInput } = require('../utils/masterInput');

// เครื่องจักร master (B4a, spec §5.1). Write = master.manage (SUP + ADMIN); read = any
// signed-in user (request form, QR landing, filters). No delete: repair history references
// machines, so they are deactivated (status 'inactive') and stay listed as such.
const DUPLICATE = 'รหัสเครื่องนี้มีอยู่แล้ว (รวมเครื่องที่ปิดใช้งาน)';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const LINE_INCLUDE = {
    line: { select: { id: true, code: true, name: true, status: true, department: { select: { id: true, code: true, name: true, status: true } } } },
    model: { select: { id: true, name: true, status: true } }, // B14a รุ่นเครื่อง
};
const BAD_MODEL = 'ไม่พบรุ่นเครื่อง หรือถูกปิดใช้งาน';

// B14a: a model must be active — except keeping the one the machine already has.
async function modelAllowed(modelId, keepId = null) {
    if (modelId == null || modelId === keepId) return true;
    return !!(await prisma.machineModel.findFirst({ where: { id: modelId, status: 'use' }, select: { id: true } }));
}

// Machines may only be put on an active line.
async function activeLineId(raw) {
    const lineId = parseInt(raw);
    if (!lineId) return null;
    const line = await prisma.line.findFirst({ where: { id: lineId, status: 'use' }, select: { id: true } });
    return line?.id ?? null;
}

module.exports = {
    // ?lineId= one line · ?q= code/name contains · ?includeInactive=1 also deactivated ones
    list: async (req, res) => {
        try {
            const lineId = parseInt(req.query.lineId);
            const q = String(req.query.q ?? '').trim();
            const rows = await prisma.machine.findMany({
                where: {
                    ...(req.query.includeInactive === '1' ? {} : { status: 'use' }),
                    ...(lineId ? { lineId } : {}),
                    ...(q ? { OR: [{ code: { contains: q } }, { name: { contains: q } }] } : {}),
                },
                orderBy: { code: 'asc' },
                include: { ...LINE_INCLUDE, _count: { select: { components: { where: { status: 'use' } } } } },
            });
            // componentCount = active components (mockup: "Press 200T · 14 components").
            return res.send({ results: rows.map(({ _count, ...m }) => ({ ...m, componentCount: _count.components })) });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // QR landing (/r/<code>). Returns inactive machines too — the page tells the user.
    byCode: async (req, res) => {
        try {
            const machine = await prisma.machine.findUnique({ where: { code: String(req.params.code) }, include: LINE_INCLUDE });
            if (!machine) return res.status(404).send({ message: 'ไม่พบเครื่องจักรรหัสนี้' });
            return res.send({ result: machine });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    create: async (req, res) => {
        try {
            const input = validateMachineInput(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const lineId = await activeLineId(req.body.lineId);
            if (!lineId) return res.status(400).send({ message: 'กรุณาเลือกไลน์' });
            if (!(await modelAllowed(input.value.modelId))) return res.status(400).send({ message: BAD_MODEL });

            const created = await prisma.machine.create({ data: { ...input.value, lineId, status: 'use' } });
            await logAudit(prisma, { entityType: 'Machine', entityId: created.id, action: 'create', actorId: req.user?.sub, after: created });
            return res.send({ message: 'success', result: { id: created.id } });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // Editable while active or not (fix a typo on a retired machine); may move line.
    update: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            if (!id) return res.status(400).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const input = validateMachineInput(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const lineId = await activeLineId(req.body.lineId);
            if (!lineId) return res.status(400).send({ message: 'กรุณาเลือกไลน์' });
            const { updatedAt } = req.body;

            const before = await prisma.machine.findUnique({ where: { id } });
            if (!before) return res.status(404).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            if (!(await modelAllowed(input.value.modelId, before.modelId))) return res.status(400).send({ message: BAD_MODEL });
            const result = await prisma.machine.updateMany({
                where: { id, ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
                data: { ...input.value, lineId },
            });
            if (result.count === 0) return res.status(409).send({ message: STALE });

            const after = await prisma.machine.findUnique({ where: { id } });
            await logAudit(prisma, { entityType: 'Machine', entityId: id, action: 'update', actorId: req.user?.sub, before, after });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // body { id, active: boolean } — deactivate instead of delete (spec §5.1).
    setStatus: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            const to = req.body.active === true ? 'use' : req.body.active === false ? 'inactive' : null;
            if (!id || !to) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const from = to === 'use' ? 'inactive' : 'use';

            // Conditional flip: a double click / two admins don't log the same change twice.
            const result = await prisma.machine.updateMany({ where: { id, status: from }, data: { status: to } });
            if (result.count === 0) return res.status(409).send({ message: STALE });
            await logAudit(prisma, { entityType: 'Machine', entityId: id, action: 'update', actorId: req.user?.sub, changes: { status: { from, to } } });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
