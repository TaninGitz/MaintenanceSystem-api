const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateLayout, parseLayout, visibleItems, keepHidden, machineIdsOf, restoreItems, machineCrew } = require('../utils/layout');
const { photoIdsOf } = require('../utils/userPhotos');
const { machineStatus } = require('../utils/lineBoard');
const P = require('../utils/repairPolicy');

// B34 (user 2026-12-04) ผังโรงงาน — one whole-factory layout (factory_layout row id 1, JSON).
// Read = any signed-in user (statuses of every machine; request details keep their own scope).
// Write = master.manage (SUP + ADMIN), optimistic lock on `version`.
const LAYOUT_ID = 1;
const STALE = 'ผังถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';
class Stale extends Error {}

const activeIdSet = async () => new Set((await prisma.machine.findMany({ where: { status: 'use' }, select: { id: true } })).map((m) => m.id));

// The one write path (save + restore): bump factory_layout from `expected` → expected + 1 (409 when
// someone saved in between), add the history row (B34 ประวัติผัง) and audit — all in `tx`.
// `build(storedItems)` returns the items to store.
async function writeLayout(tx, { expected, actorId, restoredFrom = null, build }) {
    const row = await tx.factoryLayout.findUnique({ where: { id: LAYOUT_ID } });
    const before = parseLayout(row?.data);
    const items = build(before);
    const data = JSON.stringify({ items });
    const next = expected + 1;
    if (row) {
        const r = await tx.factoryLayout.updateMany({ where: { id: LAYOUT_ID, version: expected }, data: { data, version: next, updatedById: actorId } });
        if (r.count === 0) throw new Stale();
    } else {
        if (expected !== 0) throw new Stale();
        await tx.factoryLayout.create({ data: { id: LAYOUT_ID, data, version: next, updatedById: actorId } });
    }
    await tx.factoryLayoutVersion.create({ data: { version: next, data, itemCount: items.length, restoredFrom, savedById: actorId } });
    // counts, not the JSON itself — the full layout lives in factory_layout_versions
    const changes = { version: { from: expected, to: next }, items: { from: before.length, to: items.length } };
    if (restoredFrom != null) changes.restoredFrom = { from: null, to: restoredFrom };
    await logAudit(tx, { entityType: 'FactoryLayout', entityId: LAYOUT_ID, action: row ? 'update' : 'create', actorId, changes });
    return next;
}

const activeMachines = () =>
    prisma.machine.findMany({
        where: { status: 'use' },
        select: { id: true, code: true, name: true, line: { select: { id: true, code: true, name: true } } },
        orderBy: { code: 'asc' },
    });

module.exports = {
    // { version, updatedAt, updatedBy, items (active machines only), machines: [... + machineStatus + crew],
    //   photoIds } — B35 crew = technicians on the machine's unfinished requests (utils/layout.machineCrew)
    get: async (req, res) => {
        try {
            const [machines, row, open, openLogs] = await Promise.all([
                activeMachines(),
                prisma.factoryLayout.findUnique({ where: { id: LAYOUT_ID }, include: { updatedBy: { select: { id: true, name: true } } } }),
                prisma.repairRequest.findMany({
                    where: { status: { in: P.ACTIVE_STATUSES }, machine: { status: 'use' } },
                    select: {
                        id: true, machineId: true, impact: true, status: true, stoppedAt: true,
                        assignments: { where: { leftAt: null }, select: { userId: true, role: true, user: { select: { name: true } } } },
                    },
                }),
                prisma.workLog.findMany({ where: { endedAt: null }, select: { userId: true, requestId: true } }),
            ]);
            const crew = machineCrew(open, openLogs);
            const photoIds = await photoIdsOf(Object.values(crew).flat().map((c) => c.id));
            const byMachine = new Map();
            for (const r of open) byMachine.set(r.machineId, [...(byMachine.get(r.machineId) ?? []), r]);
            const activeIds = new Set(machines.map((m) => m.id));
            return res.send({
                version: row?.version ?? 0,
                updatedAt: row?.updatedAt ?? null,
                updatedBy: row?.updatedBy ?? null,
                items: visibleItems(parseLayout(row?.data), activeIds),
                machines: machines.map((m) => ({ ...m, ...machineStatus(byMachine.get(m.id) ?? []), crew: crew[m.id] ?? [] })),
                photoIds,
            });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // body { items, version } — replaces the whole layout; spots of deactivated machines are kept.
    save: async (req, res) => {
        try {
            const version = req.body?.version;
            if (!Number.isInteger(version) || version < 0) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const activeIds = await activeIdSet();
            const v = validateLayout(req.body, activeIds);
            if (!v.ok) return res.status(400).send({ message: v.message });
            const next = await prisma.$transaction((tx) =>
                writeLayout(tx, { expected: version, actorId: req.user?.sub ?? null, build: (stored) => keepHidden(stored, v.value.items, activeIds) }),
            );
            return res.send({ message: 'success', version: next });
        } catch (e) {
            if (e instanceof Stale || e.code === 'P2002') return res.status(409).send({ message: STALE });
            return res.status(500).send({ message: e.message });
        }
    },

    // B34 ประวัติผัง — newest first: { version, savedAt, savedBy, itemCount, restoredFrom }
    versions: async (req, res) => {
        try {
            const rows = await prisma.factoryLayoutVersion.findMany({
                orderBy: { version: 'desc' },
                select: { version: true, itemCount: true, restoredFrom: true, savedAt: true, savedBy: { select: { id: true, name: true } } },
            });
            // rows copied in by the migration have no itemCount — count them from their data
            const missing = rows.filter((r) => r.itemCount == null).map((r) => r.version);
            const counted = missing.length
                ? new Map((await prisma.factoryLayoutVersion.findMany({ where: { version: { in: missing } }, select: { version: true, data: true } })).map((r) => [r.version, parseLayout(r.data).length]))
                : new Map();
            return res.send({ results: rows.map((r) => ({ ...r, itemCount: r.itemCount ?? counted.get(r.version) ?? 0 })) });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // one old version: its items as saved + the machines they refer to (with today's status: use / inactive)
    version: async (req, res) => {
        try {
            const version = parseInt(req.params.version);
            if (!version) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const row = await prisma.factoryLayoutVersion.findUnique({ where: { version }, include: { savedBy: { select: { id: true, name: true } } } });
            if (!row) return res.status(404).send({ message: 'ไม่พบผังเวอร์ชันนี้' });
            const items = parseLayout(row.data);
            const machines = await prisma.machine.findMany({
                where: { id: { in: machineIdsOf(items) } },
                select: { id: true, code: true, name: true, status: true, line: { select: { id: true, code: true, name: true } } },
            });
            return res.send({ version: row.version, savedAt: row.savedAt, savedBy: row.savedBy, restoredFrom: row.restoredFrom, items, machines });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // body { version, currentVersion } — the old version's items saved again as a new version.
    // Machines inactive now are left off (their current hidden spots kept, utils/layout.restoreItems).
    restore: async (req, res) => {
        try {
            const { version, currentVersion } = req.body ?? {};
            if (!Number.isInteger(version) || !Number.isInteger(currentVersion) || currentVersion < 0) return res.status(400).send({ message: 'ข้อมูลไม่ครบ' });
            const old = await prisma.factoryLayoutVersion.findUnique({ where: { version }, select: { data: true } });
            if (!old) return res.status(404).send({ message: 'ไม่พบผังเวอร์ชันนี้' });
            const activeIds = await activeIdSet();
            const next = await prisma.$transaction((tx) =>
                writeLayout(tx, { expected: currentVersion, actorId: req.user?.sub ?? null, restoredFrom: version, build: (stored) => restoreItems(parseLayout(old.data), stored, activeIds) }),
            );
            return res.send({ message: 'success', version: next });
        } catch (e) {
            if (e instanceof Stale || e.code === 'P2002') return res.status(409).send({ message: STALE });
            return res.status(500).send({ message: e.message });
        }
    },
};
