const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { pickPartOptions, validateSparePartInput, parseSparePartRows, sparePartImportSummary, SPARE_PART_IMPORT_MAX, SPARE_PART_COLUMNS } = require('../utils/sparePart');
const { resolveTypeLinks, withTypes, TYPES_INCLUDE } = require('../utils/componentTypeLinks');
const { sendExcel, readExcelUploadRows, cellValue } = require('../utils/excelHelper');

// อะไหล่ (B13a, spec §5.3). Read = any signed-in user (repair forms in B13b); write / import / export =
// master.manage. No delete — deactivate. Rules: utils/sparePart. Copied from FailureCodeController.
const DUPLICATE = 'รหัสนี้มีอยู่แล้ว (รวมรหัสที่ปิดใช้งาน)';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
const BAD_TYPE = 'ประเภท Component ไม่ถูกต้อง หรือถูกลบไปแล้ว';
const STATUS_TH = { use: 'ใช้งาน', inactive: 'ปิดใช้งาน' };

function auditRow(p) {
    const { id, code, name, unit, status, componentTypeIds } = withTypes(p);
    return { id, code, name, unit, status, componentTypeIds };
}

module.exports = {
    // ?q= code/name contains ?includeInactive=1
    // Dropdown (B13b): ?pick=1&componentTypeId= → active parts, bound to that type first (pickPartOptions)
    list: async (req, res) => {
        try {
            if (req.query.pick === '1') {
                const rows = await prisma.sparePart.findMany({ where: { status: 'use' }, include: TYPES_INCLUDE });
                return res.send({ results: pickPartOptions(rows.map(withTypes), parseInt(req.query.componentTypeId) || null) });
            }
            const q = String(req.query.q ?? '').trim();
            const rows = await prisma.sparePart.findMany({
                where: {
                    ...(req.query.includeInactive === '1' ? {} : { status: 'use' }),
                    ...(q ? { OR: [{ code: { contains: q } }, { name: { contains: q } }] } : {}),
                },
                orderBy: { code: 'asc' },
                include: TYPES_INCLUDE,
            });
            return res.send({ results: rows.map(withTypes) });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    create: async (req, res) => {
        try {
            const input = validateSparePartInput(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { componentTypeIds, ...data } = input.value;
            const links = await resolveTypeLinks(prisma, componentTypeIds);
            if (!links) return res.status(400).send({ message: BAD_TYPE });
            const created = await prisma.$transaction(async (tx) => {
                const p = await tx.sparePart.create({ data: { ...data, status: 'use', componentTypes: { create: links.map((componentTypeId) => ({ componentTypeId })) } }, include: TYPES_INCLUDE });
                await logAudit(tx, { entityType: 'SparePart', entityId: p.id, action: 'create', actorId: req.user?.sub, after: auditRow(p) });
                return p;
            });
            return res.send({ message: 'success', result: { id: created.id } });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // body { id, code, name, unit, componentTypeIds, updatedAt? } — any status
    update: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            if (!id) return res.status(400).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const input = validateSparePartInput(req.body);
            if (!input.ok) return res.status(400).send({ message: input.message });
            const { componentTypeIds, ...data } = input.value;
            const { updatedAt } = req.body;

            const before = await prisma.sparePart.findUnique({ where: { id }, include: TYPES_INCLUDE });
            if (!before) return res.status(404).send({ message: 'ไม่พบรายการที่จะแก้ไข' });
            const links = await resolveTypeLinks(prisma, componentTypeIds, withTypes(before).componentTypes);
            if (!links) return res.status(400).send({ message: BAD_TYPE });

            const outcome = await prisma.$transaction(async (tx) => {
                const r = await tx.sparePart.updateMany({ where: { id, ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) }, data });
                if (r.count === 0) return 'stale';
                await tx.componentTypeSparePart.deleteMany({ where: { sparePartId: id } });
                if (links.length) await tx.componentTypeSparePart.createMany({ data: links.map((componentTypeId) => ({ sparePartId: id, componentTypeId })) });
                const after = await tx.sparePart.findUnique({ where: { id }, include: TYPES_INCLUDE });
                await logAudit(tx, { entityType: 'SparePart', entityId: id, action: 'update', actorId: req.user?.sub, before: auditRow(before), after: auditRow(after) });
                return 'ok';
            });
            if (outcome === 'stale') return res.status(409).send({ message: STALE });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
            return res.status(500).send({ message: e.message });
        }
    },

    // body { id, active: boolean }
    setStatus: async (req, res) => {
        try {
            const id = parseInt(req.body.id);
            const to = req.body.active === true ? 'use' : req.body.active === false ? 'inactive' : null;
            if (!id || !to) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const from = to === 'use' ? 'inactive' : 'use';
            const result = await prisma.sparePart.updateMany({ where: { id, status: from }, data: { status: to } });
            if (result.count === 0) return res.status(409).send({ message: STALE });
            await logAudit(prisma, { entityType: 'SparePart', entityId: id, action: 'update', actorId: req.user?.sub, changes: { status: { from, to } } });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // GET /api/spare-part/export — every part (inactive too); its first 3 columns are the import format
    export: async (req, res) => {
        try {
            const rows = await prisma.sparePart.findMany({ orderBy: { code: 'asc' }, include: TYPES_INCLUDE });
            const data = rows.map(withTypes).map((p) => ({
                code: p.code,
                name: p.name,
                unit: p.unit,
                status: STATUS_TH[p.status] ?? p.status,
                componentTypes: p.componentTypes.map((t) => t.name + (t.status === 'use' ? '' : ' (ลบแล้ว)')).join(', ') || 'ทั่วไป',
            }));
            return sendExcel(res, 'spare_parts', SPARE_PART_COLUMNS, data);
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // POST /api/spare-part/import[?dryRun=1] (multipart "file": รหัส | ชื่อ | หน่วย). Writes only the
    // rows that are right (user 2026-11-30), one at a time — each conditional on what the preview read,
    // so a row changed meanwhile becomes an error instead of overwriting.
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
                .map((v, i) => ({ row: i + 2, code: cellValue(v[1]), name: cellValue(v[2]), unit: cellValue(v[3]) }))
                .filter((r) => [r.code, r.name, r.unit].some((x) => x != null && String(x).trim() !== ''));
            if (!input.length) return res.status(400).send({ message: 'ไม่พบข้อมูลในไฟล์' });
            if (input.length > SPARE_PART_IMPORT_MAX) return res.status(400).send({ message: `ไฟล์มี ${input.length} แถว เกิน ${SPARE_PART_IMPORT_MAX} แถว — กรุณาแบ่งไฟล์` });

            const all = await prisma.sparePart.findMany({ select: { id: true, code: true, name: true, unit: true, status: true } });
            const existing = new Map(all.map((p) => [p.code.toLowerCase(), p]));
            const rows = parseSparePartRows(input, existing);
            if (req.query.dryRun === '1') return res.send({ summary: sparePartImportSummary(rows), rows });

            const actorId = req.user?.sub;
            for (const r of rows) {
                if (r.status !== 'new' && r.status !== 'update') continue;
                try {
                    await prisma.$transaction(async (tx) => {
                        if (r.status === 'new') {
                            const p = await tx.sparePart.create({ data: { code: r.code, name: r.name, unit: r.unit, status: 'use' } });
                            await logAudit(tx, { entityType: 'SparePart', entityId: p.id, action: 'create', actorId, after: { code: p.code, name: p.name, unit: p.unit, status: 'use', source: 'import' } });
                            return;
                        }
                        const cur = existing.get(r.code.toLowerCase());
                        const u = await tx.sparePart.updateMany({ where: { id: r.id, name: cur.name, unit: cur.unit }, data: { name: r.name, unit: r.unit } });
                        if (u.count === 0) throw Object.assign(new Error('stale'), { stale: true });
                        await logAudit(tx, { entityType: 'SparePart', entityId: r.id, action: 'update', actorId, changes: { ...r.changes, source: { from: null, to: 'import' } } });
                    });
                } catch (e) {
                    if (e.code !== 'P2002' && !e.stale) throw e;
                    r.status = 'error';
                    r.message = e.stale ? 'ถูกแก้ไขระหว่างนำเข้า — ไม่ได้อัปเดต' : 'รหัสนี้เพิ่งถูกเพิ่ม — ไม่ได้นำเข้า';
                }
            }
            return res.send({ summary: sparePartImportSummary(rows), rows });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
