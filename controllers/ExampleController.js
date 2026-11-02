const prisma = require('../utils/prismaClient');
const { sendExcel, readExcelUploadRows } = require('../utils/excelHelper');
const { logAudit } = require('../utils/auditLog');

// Reference CRUD controller. Copy this shape for each master-data resource, rename
// `example`/`Example`, then delete this file. Conventions demonstrated here:
//   - one shared prisma client (require, never `new PrismaClient()`)
//   - every method wrapped in try/catch
//   - response shape: list → { results }, mutation → { message: 'success' }, error → { message }
//   - soft delete (status flip), not a hard delete
//   - P2002 handled as a friendly duplicate message
//   - optimistic locking via updatedAt (lost-update protection)
//   - conditional updateMany (status guard) for concurrent state transitions
//   - audit trail: logAudit(...) after each write (create/update/remove) — see utils/auditLog.js
module.exports = {
    list: async (req, res) => {
        try {
            const rows = await prisma.example.findMany({
                where: { status: 'use' },
                orderBy: { code: 'asc' },
            });
            return res.send({ results: rows });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    create: async (req, res) => {
        try {
            const { code, name } = req.body;
            const created = await prisma.example.create({ data: { code, name, status: 'use' } });
            // Audit: create → log the new row's fields verbatim (no `before` to diff against).
            await logAudit(prisma, { entityType: 'Example', entityId: created.id, action: 'create', actorId: req.user?.sub, after: created });
            return res.send({ message: 'success', result: { id: created.id } });
        } catch (e) {
            // P2002 = unique constraint (here: `code`). Turn the raw DB error into a
            // message the UI can show, instead of a 500.
            if (e.code === 'P2002') return res.status(400).send({ message: 'Code already exists' });
            return res.status(500).send({ message: e.message });
        }
    },

    update: async (req, res) => {
        try {
            const { id, code, name, updatedAt } = req.body;

            // Snapshot BEFORE the write so the audit diff compares full DB rows, not the payload.
            const before = await prisma.example.findFirst({ where: { id, status: 'use' } });

            // Optimistic lock: only update if the row hasn't changed since the client
            // loaded it. If someone else saved first, count === 0 → tell them to reload
            // instead of silently overwriting their change (lost update).
            const result = await prisma.example.updateMany({
                where: { id, status: 'use', ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
                data: { code, name },
            });
            if (result.count === 0) {
                return res.status(409).send({ message: 'This record was changed by someone else. Please reload.' });
            }
            // Audit: diff the fresh row against the pre-write snapshot (only changed fields logged).
            const after = await prisma.example.findFirst({ where: { id } });
            await logAudit(prisma, { entityType: 'Example', entityId: id, action: 'update', actorId: req.user?.sub, before, after });
            return res.send({ message: 'success' });
        } catch (e) {
            if (e.code === 'P2002') return res.status(400).send({ message: 'Code already exists' });
            return res.status(500).send({ message: e.message });
        }
    },

    remove: async (req, res) => {
        try {
            const id = parseInt(req.params.id);
            await prisma.example.update({
                where: { id },
                data: { status: 'delete' }, // soft delete — never destroy the row
            });
            // Audit: a soft delete is just a status transition — hand-build the changes object.
            await logAudit(prisma, { entityType: 'Example', entityId: id, action: 'delete', actorId: req.user?.sub, changes: { status: { from: 'use', to: 'delete' } } });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // Demonstrates a concurrency-safe state transition: whichever request flips the
    // status first wins; the rest get count === 0 and a clear message (no double-apply).
    // This is the generic pattern behind "approve/reject", "claim", "close", etc.
    claim: async (req, res) => {
        try {
            const id = parseInt(req.params.id);
            const result = await prisma.example.updateMany({
                where: { id, status: 'use' },
                data: { status: 'claimed' },
            });
            if (result.count === 0) {
                return res.status(409).send({ message: 'Already claimed or unavailable' });
            }
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    exportExcel: async (req, res) => {
        try {
            const rows = await prisma.example.findMany({ where: { status: 'use' }, orderBy: { code: 'asc' } });
            const columns = [
                { header: 'Code', key: 'code', width: 20 },
                { header: 'Name', key: 'name', width: 40 },
            ];
            await sendExcel(res, 'Examples', columns, rows);
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    importExcel: async (req, res) => {
        try {
            if (!req.files?.fileExcel) return res.status(400).send({ message: 'No file uploaded' });
            const rows = await readExcelUploadRows(req.files.fileExcel);
            let imported = 0;
            for (const row of rows) {
                const code = row[1]; // column A
                const name = row[2]; // column B
                if (!code) continue;
                await prisma.example.upsert({
                    where: { code: String(code) },
                    update: { name: String(name ?? ''), status: 'use' },
                    create: { code: String(code), name: String(name ?? ''), status: 'use' },
                });
                imported++;
            }
            return res.send({ message: 'success', result: { imported } });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
