// Small masters an Excel import may name before they exist (B38 failure codes / B39 machines /
// B40 model templates): look them up by name the way the pure parsers do, and create a missing one
// on its own (audited) before the rows are written. If someone just created the same name, use theirs.
const prisma = require('./prismaClient');
const { logAudit } = require('./auditLog');
const { nameKey } = require('./machineImport');
const { typeKey } = require('./failureCodeImport');

// Map<key, row>: an active row wins over an inactive / deleted one of the same name.
function byName(rows, key) {
    const map = new Map();
    for (const r of rows) if (r.status !== 'use') map.set(key(r.name), r);
    for (const r of rows) if (r.status === 'use') map.set(key(r.name), r);
    return map;
}

async function typesByName() {
    return byName(await prisma.componentType.findMany({ select: { id: true, name: true, status: true } }), typeKey);
}

async function modelsByName() {
    return byName(await prisma.machineModel.findMany({ select: { id: true, name: true, status: true } }), nameKey);
}

// Returns the new (or just-created-by-someone-else) id, or null.
async function createNamed(table, entityType, name, actorId) {
    try {
        return await prisma.$transaction(async (tx) => {
            const row = await tx[table].create({ data: { name, status: 'use' } });
            await logAudit(tx, { entityType, entityId: row.id, action: 'create', actorId, after: { name: row.name, status: 'use', source: 'import' } });
            return row.id;
        });
    } catch (e) {
        if (e.code !== 'P2002') throw e;
        const row = await prisma[table].findFirst({ where: { name, status: 'use' }, select: { id: true } });
        return row?.id ?? null;
    }
}

const createType = (name, actorId) => createNamed('componentType', 'ComponentType', name, actorId);
const createModel = (name, actorId) => createNamed('machineModel', 'MachineModel', name, actorId);

module.exports = { typesByName, modelsByName, createType, createModel };
