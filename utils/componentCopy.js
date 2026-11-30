// Copy a component tree between owners (B4b machine → machine, B14b template → machine / machine →
// template). Rules for what is copied stay in utils/componentTree.copyPlan (active nodes whose whole
// ancestry is active, parents first). `store` says which table / owner column (TREE_STORES).
const { copyPlan } = require('./componentTree');

const TREE_STORES = {
    component: { table: 'component', owner: 'machineId', entityType: 'Component' },
    template: { table: 'componentTemplate', owner: 'modelId', entityType: 'ComponentTemplate' },
};
const TREE_SELECT = { id: true, parentId: true, name: true, componentTypeId: true, status: true };

// Rows of one owner, shaped for utils/componentTree (it checks `machineId` = the owner id).
async function treeNodes(client, store, ownerId) {
    const rows = await client[store.table].findMany({ where: { [store.owner]: ownerId }, select: { ...TREE_SELECT, [store.owner]: true } });
    return rows.map((r) => ({ ...r, machineId: r[store.owner] }));
}

// Inside a transaction: create the plan under `to`; returns how many rows were created.
async function copyTree(tx, from, fromId, to, toId) {
    const plan = copyPlan(await treeNodes(tx, from, fromId));
    const newId = new Map();
    for (const p of plan) {
        const row = await tx[to.table].create({
            data: { [to.owner]: toId, parentId: p.sourceParentId ? newId.get(p.sourceParentId) : null, name: p.name, componentTypeId: p.componentTypeId, status: 'use' },
        });
        newId.set(p.sourceId, row.id);
    }
    return plan.length;
}

module.exports = { TREE_STORES, treeNodes, copyTree };
