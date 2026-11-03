// Component tree rules (B4b, spec §5.1). Pure — callers pass the machine's component rows
// ({ id, machineId, parentId, name, componentTypeId, status }) loaded from the DB.
// Depth is capped at 3 (user decision 2026-11-03: system → part → sub-part keeps the
// technician's picker short on a phone and reports drill down evenly).
const MAX_DEPTH = 3;

const childrenOf = (nodes, id) => nodes.filter((n) => n.parentId === id);

function descendantIds(nodes, id) {
    const out = [];
    const stack = childrenOf(nodes, id).map((n) => n.id);
    while (stack.length) {
        const cur = stack.pop();
        out.push(cur);
        stack.push(...childrenOf(nodes, cur).map((n) => n.id));
    }
    return out;
}

// 1 for a top-level node, 2 under it, ...
function depthOf(nodes, id) {
    let depth = 0;
    for (let cur = nodes.find((n) => n.id === id); cur; cur = nodes.find((n) => n.id === cur.parentId)) depth++;
    return depth;
}

// Levels in the subtree rooted at id, counting id itself (a leaf = 1).
function heightOf(nodes, id) {
    const kids = childrenOf(nodes, id);
    return 1 + (kids.length ? Math.max(...kids.map((k) => heightOf(nodes, k.id))) : 0);
}

// Can node `nodeId` (null = a new node) sit under `parentId` (null = top level) on `machineId`?
function checkPlacement(nodes, { machineId, nodeId, parentId }) {
    if (parentId != null) {
        const parent = nodes.find((n) => n.id === parentId && n.machineId === machineId);
        if (!parent) return { ok: false, message: 'ไม่พบ Component แม่' };
        if (nodeId != null && (parentId === nodeId || descendantIds(nodes, nodeId).includes(parentId))) {
            return { ok: false, message: 'ย้ายไปอยู่ใต้ตัวเองหรือลูกของตัวเองไม่ได้' };
        }
        if (parent.status !== 'use') return { ok: false, message: 'Component แม่ถูกปิดใช้งานอยู่' };
    }
    const parentDepth = parentId == null ? 0 : depthOf(nodes, parentId);
    const height = nodeId == null ? 1 : heightOf(nodes, nodeId);
    if (parentDepth + height > MAX_DEPTH) return { ok: false, message: `Component ซ้อนได้ไม่เกิน ${MAX_DEPTH} ระดับ` };
    return { ok: true };
}

// Rows to create when copying a machine's tree: active nodes whose whole ancestry is active,
// parents before children (so the caller can map sourceParentId → the new parent's id).
function copyPlan(nodes) {
    const plan = [];
    const walk = (parentId) => {
        for (const n of childrenOf(nodes, parentId).filter((x) => x.status === 'use')) {
            plan.push({ sourceId: n.id, sourceParentId: n.parentId, name: n.name, componentTypeId: n.componentTypeId });
            walk(n.id);
        }
    };
    walk(null);
    return plan;
}

module.exports = { MAX_DEPTH, checkPlacement, descendantIds, copyPlan };
