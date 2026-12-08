const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { GROUPS, GROUP_TH, validateFailureCodeInput, pickOptions } = require('../utils/failureCode');
const { resolveTypeLinks, withTypes, TYPES_INCLUDE } = require('../utils/componentTypeLinks');
const { FC_IMPORT_MAX, FC_COLUMNS, GENERAL, typeKey, parseFailureCodeRows, failureCodeImportSummary } = require('../utils/failureCodeImport');
const { sendExcelWorkbook, readExcelUploadRows, cellValue } = require('../utils/excelHelper');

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
const STATUS_TH = { use: 'ใช้งาน', inactive: 'ปิดใช้งาน' };
const typeLabel = (t) => t.name + (t.status === 'use' ? '' : ' (ลบแล้ว)');

// B38 import: every type by typeKey — an active type wins over a deleted one of the same name.
async function typeMap() {
    const all = await prisma.componentType.findMany({ select: { id: true, name: true, status: true } });
    const map = new Map();
    for (const t of all) if (t.status !== 'use') map.set(typeKey(t.name), t);
    for (const t of all) if (t.status === 'use') map.set(typeKey(t.name), t);
    return map;
}

// B38: a type the file names that isn't there yet. Created on its own (audited) before the rows; if
// someone just created the same name, use theirs. Returns the id, or null.
async function createType(name, actorId) {
    try {
        return await prisma.$transaction(async (tx) => {
            const t = await tx.componentType.create({ data: { name, status: 'use' } });
            await logAudit(tx, { entityType: 'ComponentType', entityId: t.id, action: 'create', actorId, after: { name: t.name, status: 'use', source: 'import' } });
            return t.id;
        });
    } catch (e) {
        if (e.code !== 'P2002') throw e;
        const t = await prisma.componentType.findFirst({ where: { name, status: 'use' }, select: { id: true } });
        return t?.id ?? null;
    }
}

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

    // B38 — every code (inactive too), grouped as the tabs are, + a sheet of the values the import takes.
    export: async (req, res) => {
        try {
            const rows = (await prisma.failureCode.findMany({ orderBy: { code: 'asc' }, include: INCLUDE })).map(shape);
            rows.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
            const data = rows.map((f) => ({
                group: GROUP_TH[f.group] ?? f.group,
                code: f.code,
                name: f.name,
                types: f.componentTypes.map(typeLabel).sort((a, b) => a.localeCompare(b, 'th')).join(', ') || GENERAL, // by name, as the tab shows them
                status: STATUS_TH[f.status] ?? f.status,
            }));
            const types = (await prisma.componentType.findMany({ where: { status: 'use' }, select: { name: true } })).map((t) => t.name).sort((a, b) => a.localeCompare(b, 'th'));
            const groups = GROUPS.map((g) => GROUP_TH[g]);
            const ref = Array.from({ length: Math.max(groups.length, types.length + 1) }, (_, i) => ({
                group: groups[i] ?? '',
                type: i === 0 ? `${GENERAL} (ไม่ผูกประเภท)` : (types[i - 1] ?? ''),
            }));
            return sendExcelWorkbook(res, 'failure_codes', [
                { name: 'Failure code', columns: FC_COLUMNS, rows: data }, // first: the import reads worksheets[0]
                {
                    name: 'ค่าที่ใช้ได้',
                    columns: [
                        { header: 'กลุ่ม', key: 'group', width: 14 },
                        { header: 'ประเภท Component (หลายประเภทคั่นด้วย , · ชื่อใหม่ = สร้างให้)', key: 'type', width: 56 },
                    ],
                    rows: ref,
                },
            ]);
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // POST /api/failure-code/import[?dryRun=1] (multipart "file": กลุ่ม | รหัส | ชื่อ | ประเภท Component).
    // Rules: utils/failureCodeImport. New types first, then the rows that are right one at a time —
    // each conditional on the updatedAt this request read, so a row changed meanwhile becomes an error.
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
                .map((v, i) => ({ row: i + 2, group: cellValue(v[1]), code: cellValue(v[2]), name: cellValue(v[3]), types: cellValue(v[4]) }))
                .filter((r) => [r.group, r.code, r.name, r.types].some((x) => x != null && String(x).trim() !== ''));
            if (!input.length) return res.status(400).send({ message: 'ไม่พบข้อมูลในไฟล์' });
            if (input.length > FC_IMPORT_MAX) return res.status(400).send({ message: `ไฟล์มี ${input.length} แถว เกิน ${FC_IMPORT_MAX} แถว — กรุณาแบ่งไฟล์` });

            const all = (await prisma.failureCode.findMany({ include: INCLUDE })).map(shape);
            const existing = new Map(
                all.map((f) => [
                    f.code.toLowerCase(),
                    { id: f.id, group: f.group, code: f.code, name: f.name, status: f.status, updatedAt: f.updatedAt.toISOString(), typeNames: f.componentTypes.filter((t) => t.status === 'use').map((t) => t.name) },
                ]),
            );
            const types = await typeMap();
            const rows = parseFailureCodeRows(input, { existing, types });
            if (req.query.dryRun === '1') return res.send({ summary: failureCodeImportSummary(rows), rows });

            const actorId = req.user?.sub;
            const typeIds = new Map([...types].filter(([, t]) => t.status === 'use').map(([k, t]) => [k, t.id]));
            for (const name of failureCodeImportSummary(rows).newTypes) {
                const id = await createType(name, actorId);
                if (id) typeIds.set(typeKey(name), id);
            }

            for (const r of rows) {
                if (r.status !== 'new' && r.status !== 'update') continue;
                const ids = r.typeNames.map((n) => typeIds.get(typeKey(n)));
                if (ids.some((id) => !id)) {
                    r.status = 'error';
                    r.message = 'สร้างประเภท Component ใหม่ไม่สำเร็จ — ไม่ได้นำเข้า';
                    continue;
                }
                try {
                    await prisma.$transaction(async (tx) => {
                        if (r.status === 'new') {
                            const fc = await tx.failureCode.create({
                                data: { group: r.group, code: r.code, name: r.name, status: 'use', componentTypes: { create: ids.map((componentTypeId) => ({ componentTypeId })) } },
                            });
                            await logAudit(tx, { entityType: 'FailureCode', entityId: fc.id, action: 'create', actorId, after: { group: r.group, code: r.code, name: r.name, status: 'use', componentTypeIds: ids, source: 'import' } });
                            return;
                        }
                        const u = await tx.failureCode.updateMany({ where: { id: r.id, updatedAt: new Date(r.updatedAt) }, data: { name: r.name } });
                        if (u.count === 0) throw Object.assign(new Error('stale'), { stale: true });
                        // links to deleted types stay (componentTypeLinks) — only the active ones follow the file
                        await tx.componentTypeFailureCode.deleteMany({ where: { failureCodeId: r.id, componentType: { status: 'use' } } });
                        if (ids.length) await tx.componentTypeFailureCode.createMany({ data: ids.map((componentTypeId) => ({ failureCodeId: r.id, componentTypeId })) });
                        await logAudit(tx, { entityType: 'FailureCode', entityId: r.id, action: 'update', actorId, changes: { ...r.changes, source: { from: null, to: 'import' } } });
                    });
                } catch (e) {
                    if (e.code !== 'P2002' && !e.stale) throw e;
                    r.status = 'error';
                    r.message = e.stale ? 'ถูกแก้ไขระหว่างนำเข้า — ไม่ได้อัปเดต' : 'รหัสนี้เพิ่งถูกเพิ่ม — ไม่ได้นำเข้า';
                }
            }
            return res.send({ summary: failureCodeImportSummary(rows), rows });
        } catch (e) {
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
