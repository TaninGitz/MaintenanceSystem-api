const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateMachineInput } = require('../utils/masterInput');
const { TREE_STORES, copyTree } = require('../utils/componentCopy');
const { validateDeactivateReason, currentDeactivation } = require('../utils/machineStatus');
const { copyPlan } = require('../utils/componentTree');
const { MACHINE_IMPORT_MAX, MACHINE_COLUMNS, nameKey, parseMachineRows, machineImportSummary } = require('../utils/machineImport');
const { sendExcelWorkbook, readExcelUploadRows, cellValue } = require('../utils/excelHelper');

// เครื่องจักร master (B4a, spec §5.1). Write = master.manage (SUP + ADMIN); read = any
// signed-in user (request form, QR landing, filters). No delete: repair history references
// machines, so they are deactivated (status 'inactive') and stay listed as such.
const DUPLICATE = 'รหัสเครื่องนี้มีอยู่แล้ว (รวมเครื่องที่ปิดใช้งาน)';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const LINE_INCLUDE = {
    line: { select: { id: true, code: true, name: true, status: true, department: { select: { id: true, code: true, name: true, status: true } } } },
    // B14a รุ่นเครื่อง (+ B14b: active template nodes, for "ใช้แม่แบบของรุ่น")
    model: { select: { id: true, name: true, status: true, _count: { select: { templates: { where: { status: 'use' } } } } } },
};
const BAD_MODEL = 'ไม่พบรุ่นเครื่อง หรือถูกปิดใช้งาน';
// B32: newest status-log row first (createdAt, then id) — currentDeactivation picks from it.
const LOG_ORDER = [{ createdAt: 'desc' }, { id: 'desc' }];
const LOG_SELECT = { id: true, action: true, reasonCode: true, reasonText: true, createdAt: true, updatedAt: true, actor: { select: { id: true, name: true } } };
const NOT_INACTIVE = 'เครื่องนี้ไม่ได้ปิดใช้งานอยู่';
class Stale extends Error {}
const STATUS_TH = { use: 'ใช้งาน', inactive: 'ปิดใช้งาน' };
const cmpText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// B39 import: every model by nameKey (an active one wins over an inactive one of the same name), with
// how many nodes a new machine of that model would get (utils/componentTree.copyPlan, as copyTree).
async function modelMap() {
    const [models, nodes] = await Promise.all([
        prisma.machineModel.findMany({ select: { id: true, name: true, status: true } }),
        prisma.componentTemplate.findMany({ select: { id: true, parentId: true, modelId: true, status: true, name: true, componentTypeId: true } }),
    ]);
    const map = new Map();
    for (const m of [...models.filter((x) => x.status !== 'use'), ...models.filter((x) => x.status === 'use')]) {
        map.set(nameKey(m.name), { ...m, templateCount: copyPlan(nodes.filter((n) => n.modelId === m.id)).length });
    }
    return map;
}

// B39: a model the file names that isn't there yet — created on its own (audited) before the rows;
// if someone just created the same name, use theirs. Returns the id, or null.
async function createModel(name, actorId) {
    try {
        return await prisma.$transaction(async (tx) => {
            const m = await tx.machineModel.create({ data: { name, status: 'use' } });
            await logAudit(tx, { entityType: 'MachineModel', entityId: m.id, action: 'create', actorId, after: { name: m.name, status: 'use', source: 'import' } });
            return m.id;
        });
    } catch (e) {
        if (e.code !== 'P2002') throw e;
        const m = await prisma.machineModel.findFirst({ where: { name, status: 'use' }, select: { id: true } });
        return m?.id ?? null;
    }
}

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
    // (+ B32 `inactive` = why each deactivated one is off: { reasonCode, reasonText, createdAt, actor }
    // or null when it was deactivated before B32 and nobody has filled a reason in yet).
    list: async (req, res) => {
        try {
            const lineId = parseInt(req.query.lineId);
            const q = String(req.query.q ?? '').trim();
            const withInactive = req.query.includeInactive === '1';
            const rows = await prisma.machine.findMany({
                where: {
                    ...(withInactive ? {} : { status: 'use' }),
                    ...(lineId ? { lineId } : {}),
                    ...(q ? { OR: [{ code: { contains: q } }, { name: { contains: q } }] } : {}),
                },
                orderBy: { code: 'asc' },
                include: {
                    ...LINE_INCLUDE,
                    _count: { select: { components: { where: { status: 'use' } } } },
                    ...(withInactive ? { statusLogs: { orderBy: LOG_ORDER, take: 1, select: LOG_SELECT } } : {}),
                },
            });
            // componentCount = active components (mockup: "Press 200T · 14 components").
            return res.send({
                results: rows.map(({ _count, statusLogs, ...m }) => ({
                    ...m,
                    componentCount: _count.components,
                    ...(withInactive ? { inactive: m.status === 'inactive' ? currentDeactivation(statusLogs) : null } : {}),
                })),
            });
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

            // B14b: a machine of a model starts with a copy of the model's active template (same tx)
            const out = await prisma.$transaction(async (tx) => {
                const created = await tx.machine.create({ data: { ...input.value, lineId, status: 'use' } });
                const copied = created.modelId ? await copyTree(tx, TREE_STORES.template, created.modelId, TREE_STORES.component, created.id) : 0;
                await logAudit(tx, { entityType: 'Machine', entityId: created.id, action: 'create', actorId: req.user?.sub, after: { ...created, ...(copied ? { componentsFromTemplate: copied } : {}) } });
                return { id: created.id, componentsFromTemplate: copied };
            });
            return res.send({ message: 'success', result: out });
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

    // body { id, active: boolean, reasonCode?, reasonText? } — deactivate instead of delete (spec §5.1).
    // B32: deactivating needs a reason; every flip is a machine_status_logs row (same tx).
    setStatus: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            const to = req.body.active === true ? 'use' : req.body.active === false ? 'inactive' : null;
            if (!id || !to) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const from = to === 'use' ? 'inactive' : 'use';
            let reason = { reasonCode: null, reasonText: null };
            if (to === 'inactive') {
                const v = validateDeactivateReason(req.body);
                if (!v.ok) return res.status(400).send({ message: v.message });
                reason = v.value;
            }
            const actorId = req.user?.sub ?? null;

            await prisma.$transaction(async (tx) => {
                // Conditional flip: a double click / two admins don't log the same change twice.
                const result = await tx.machine.updateMany({ where: { id, status: from }, data: { status: to } });
                if (result.count === 0) throw new Stale();
                await tx.machineStatusLog.create({ data: { machineId: id, action: to === 'use' ? 'ACTIVATE' : 'DEACTIVATE', ...reason, actorId } });
                const changes = { status: { from, to } };
                if (to === 'inactive') {
                    changes.reasonCode = { from: null, to: reason.reasonCode };
                    if (reason.reasonText) changes.reasonText = { from: null, to: reason.reasonText };
                }
                await logAudit(tx, { entityType: 'Machine', entityId: id, action: 'update', actorId, changes });
            });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e instanceof Stale) return res.status(409).send({ message: STALE });
            return res.status(500).send({ message: e.message });
        }
    },

    // B32 body { id, reasonCode, reasonText? } — fix / fill in why an inactive machine is off.
    // Edits its current DEACTIVATE row; a machine deactivated before B32 has none → one is created
    // (its date = now, the real one is unknown).
    setStatusReason: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            if (!id) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const v = validateDeactivateReason(req.body);
            if (!v.ok) return res.status(400).send({ message: v.message });
            const actorId = req.user?.sub ?? null;

            const machine = await prisma.machine.findUnique({
                where: { id },
                select: { status: true, statusLogs: { orderBy: LOG_ORDER, take: 1, select: LOG_SELECT } },
            });
            if (!machine) return res.status(404).send({ message: 'ไม่พบเครื่องจักร' });
            if (machine.status !== 'inactive') return res.status(409).send({ message: NOT_INACTIVE });
            const current = currentDeactivation(machine.statusLogs);

            await prisma.$transaction(async (tx) => {
                if (current) await tx.machineStatusLog.update({ where: { id: current.id }, data: v.value });
                else await tx.machineStatusLog.create({ data: { machineId: id, action: 'DEACTIVATE', ...v.value, actorId } });
                const changes = {};
                for (const k of ['reasonCode', 'reasonText']) {
                    const before = current?.[k] ?? null;
                    if (before !== v.value[k]) changes[k] = { from: before, to: v.value[k] };
                }
                await logAudit(tx, { entityType: 'Machine', entityId: id, action: 'update', actorId, changes });
            });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // B32: deactivate / activate history of one machine, newest first.
    statusLogs: async (req, res) => {
        try {
            const id = parseInt(req.params.id);
            if (!id) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const results = await prisma.machineStatusLog.findMany({ where: { machineId: id }, orderBy: LOG_ORDER, select: LOG_SELECT });
            return res.send({ results });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // B39 — every machine (inactive too) by line then code, + a sheet of the lines / models the import takes.
    export: async (req, res) => {
        try {
            const rows = await prisma.machine.findMany({ include: { line: { select: { code: true } }, model: { select: { name: true } } } });
            rows.sort((a, b) => cmpText(a.line.code, b.line.code) || cmpText(a.code, b.code));
            const data = rows.map((m) => ({ code: m.code, name: m.name, line: m.line.code, model: m.model?.name ?? '', status: STATUS_TH[m.status] ?? m.status }));
            const lines = await prisma.line.findMany({ where: { status: 'use' }, orderBy: { code: 'asc' }, select: { code: true, name: true, department: { select: { code: true } } } });
            const models = (await prisma.machineModel.findMany({ where: { status: 'use' }, select: { name: true } })).map((m) => m.name).sort((a, b) => a.localeCompare(b, 'th'));
            const ref = Array.from({ length: Math.max(lines.length, models.length) }, (_, i) => ({
                line: lines[i]?.code ?? '',
                lineName: lines[i] ? `${lines[i].name} (แผนก ${lines[i].department.code})` : '',
                model: models[i] ?? '',
            }));
            return sendExcelWorkbook(res, 'machines', [
                { name: 'เครื่องจักร', columns: MACHINE_COLUMNS, rows: data }, // first: the import reads worksheets[0]
                {
                    name: 'ค่าที่ใช้ได้',
                    columns: [
                        { header: 'รหัสไลน์', key: 'line', width: 12 },
                        { header: 'ชื่อไลน์', key: 'lineName', width: 32 },
                        { header: 'รุ่น (ว่าง = ไม่ระบุ · ชื่อใหม่ = สร้างให้)', key: 'model', width: 40 },
                    ],
                    rows: ref,
                },
            ]);
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // POST /api/machine/import[?dryRun=1] (multipart "file": รหัสเครื่อง | ชื่อ | รหัสไลน์ | รุ่น).
    // Rules: utils/machineImport. New models first, then the rows that are right one at a time — a new
    // machine copies its model's template in the same tx (as create); an update is conditional on the
    // updatedAt this request read and never touches the component tree.
    import: async (req, res) => {
        try {
            const file = req.files?.file;
            if (!file) return res.status(400).send({ message: 'กรุณาเลือกไฟล์ Excel' });
            let raw;
            try {
                raw = await readExcelUploadRows(file);
            } catch {
                return res.status(400).send({ message: 'อ่านไฟล์ไม่ได้ (รองรับเฉพาะ .xlsx)' });
            }
            const input = raw
                .map((v, i) => ({ row: i + 2, code: cellValue(v[1]), name: cellValue(v[2]), line: cellValue(v[3]), model: cellValue(v[4]) }))
                .filter((r) => [r.code, r.name, r.line, r.model].some((x) => x != null && String(x).trim() !== ''));
            if (!input.length) return res.status(400).send({ message: 'ไม่พบข้อมูลในไฟล์' });
            if (input.length > MACHINE_IMPORT_MAX) return res.status(400).send({ message: `ไฟล์มี ${input.length} แถว เกิน ${MACHINE_IMPORT_MAX} แถว — กรุณาแบ่งไฟล์` });

            const all = await prisma.machine.findMany({ include: { line: { select: { code: true } }, model: { select: { name: true } } } });
            const existing = new Map(
                all.map((m) => [m.code.toLowerCase(), { id: m.id, code: m.code, name: m.name, lineCode: m.line.code, modelId: m.modelId, modelName: m.model?.name ?? '', status: m.status, updatedAt: m.updatedAt.toISOString() }]),
            );
            const lineRows = await prisma.line.findMany({ select: { id: true, code: true, status: true } });
            const lines = new Map();
            for (const l of [...lineRows.filter((x) => x.status !== 'use'), ...lineRows.filter((x) => x.status === 'use')]) lines.set(l.code.toLowerCase(), l);
            const models = await modelMap();
            const rows = parseMachineRows(input, { existing, lines, models });
            if (req.query.dryRun === '1') return res.send({ summary: machineImportSummary(rows), rows });

            const actorId = req.user?.sub;
            const newModelIds = new Map();
            for (const name of machineImportSummary(rows).newModels) {
                const id = await createModel(name, actorId);
                if (id) newModelIds.set(nameKey(name), id);
            }

            for (const r of rows) {
                if (r.status !== 'new' && r.status !== 'update') continue;
                const modelId = r.newModel ? newModelIds.get(nameKey(r.newModel)) : r.modelId;
                if (r.newModel && !modelId) {
                    r.status = 'error';
                    r.message = 'สร้างรุ่นใหม่ไม่สำเร็จ — ไม่ได้นำเข้า';
                    continue;
                }
                try {
                    await prisma.$transaction(async (tx) => {
                        if (r.status === 'new') {
                            const m = await tx.machine.create({ data: { code: r.code, name: r.name, lineId: r.lineId, modelId: modelId ?? null, status: 'use' } });
                            const copied = m.modelId ? await copyTree(tx, TREE_STORES.template, m.modelId, TREE_STORES.component, m.id) : 0;
                            await logAudit(tx, { entityType: 'Machine', entityId: m.id, action: 'create', actorId, after: { ...m, ...(copied ? { componentsFromTemplate: copied } : {}), source: 'import' } });
                            r.templateCount = copied;
                            return;
                        }
                        const u = await tx.machine.updateMany({ where: { id: r.id, updatedAt: new Date(r.updatedAt) }, data: { name: r.name, lineId: r.lineId, modelId: modelId ?? null } });
                        if (u.count === 0) throw new Stale();
                        await logAudit(tx, { entityType: 'Machine', entityId: r.id, action: 'update', actorId, changes: { ...r.changes, source: { from: null, to: 'import' } } });
                    });
                } catch (e) {
                    if (e.code !== 'P2002' && !(e instanceof Stale)) throw e;
                    r.status = 'error';
                    r.message = e instanceof Stale ? 'ถูกแก้ไขระหว่างนำเข้า — ไม่ได้อัปเดต' : 'รหัสนี้เพิ่งถูกเพิ่ม — ไม่ได้นำเข้า';
                }
            }
            return res.send({ summary: machineImportSummary(rows), rows });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
