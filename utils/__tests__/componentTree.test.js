const { MAX_DEPTH, checkPlacement, descendantIds, copyPlan } = require('../componentTree');

// Machine 1:            Machine 2:
//  1 ระบบไฮดรอลิก         10 ระบบลม
//  ├─ 2 ปั๊ม
//  │  └─ 3 ซีลเพลา
//  └─ 4 กระบอกสูบ (inactive)
//     └─ 5 ซีลกระบอก (inactive)
//  6 ระบบไฟฟ้า
const N = [
    { id: 1, machineId: 1, parentId: null, name: 'ระบบไฮดรอลิก', componentTypeId: null, status: 'use' },
    { id: 2, machineId: 1, parentId: 1, name: 'ปั๊ม', componentTypeId: 7, status: 'use' },
    { id: 3, machineId: 1, parentId: 2, name: 'ซีลเพลา', componentTypeId: 8, status: 'use' },
    { id: 4, machineId: 1, parentId: 1, name: 'กระบอกสูบ', componentTypeId: 9, status: 'inactive' },
    { id: 5, machineId: 1, parentId: 4, name: 'ซีลกระบอก', componentTypeId: 8, status: 'inactive' },
    { id: 6, machineId: 1, parentId: null, name: 'ระบบไฟฟ้า', componentTypeId: null, status: 'use' },
    { id: 10, machineId: 2, parentId: null, name: 'ระบบลม', componentTypeId: null, status: 'use' },
];

describe('checkPlacement — new node (nodeId null)', () => {
    it('top level and under level 1/2 are fine', () => {
        expect(MAX_DEPTH).toBe(3);
        expect(checkPlacement(N, { machineId: 1, nodeId: null, parentId: null }).ok).toBe(true);
        expect(checkPlacement(N, { machineId: 1, nodeId: null, parentId: 1 }).ok).toBe(true);
        expect(checkPlacement(N, { machineId: 1, nodeId: null, parentId: 2 }).ok).toBe(true);
    });

    it('rejects a 4th level', () => {
        expect(checkPlacement(N, { machineId: 1, nodeId: null, parentId: 3 })).toEqual({ ok: false, message: 'Component ซ้อนได้ไม่เกิน 3 ระดับ' });
    });

    it('parent must exist, be on the same machine, and be active', () => {
        expect(checkPlacement(N, { machineId: 1, nodeId: null, parentId: 99 }).message).toBe('ไม่พบ Component แม่');
        expect(checkPlacement(N, { machineId: 1, nodeId: null, parentId: 10 }).message).toBe('ไม่พบ Component แม่');
        expect(checkPlacement(N, { machineId: 1, nodeId: null, parentId: 4 }).message).toBe('Component แม่ถูกปิดใช้งานอยู่');
    });
});

describe('checkPlacement — moving an existing node', () => {
    it('can move a leaf anywhere within depth', () => {
        expect(checkPlacement(N, { machineId: 1, nodeId: 3, parentId: 6 }).ok).toBe(true);
        expect(checkPlacement(N, { machineId: 1, nodeId: 3, parentId: null }).ok).toBe(true);
    });

    it('counts the moved subtree height: 2 (with child 3) under 6 → depth 3 OK, under 2-level node → too deep', () => {
        expect(checkPlacement(N, { machineId: 1, nodeId: 2, parentId: 6 }).ok).toBe(true);
        // 1 (with 2 levels below) under 6 would make 4 levels
        expect(checkPlacement(N, { machineId: 1, nodeId: 1, parentId: 6 }).ok).toBe(false);
    });

    it('cannot become its own parent or go under its descendant (cycle)', () => {
        expect(checkPlacement(N, { machineId: 1, nodeId: 2, parentId: 2 }).message).toBe('ย้ายไปอยู่ใต้ตัวเองหรือลูกของตัวเองไม่ได้');
        expect(checkPlacement(N, { machineId: 1, nodeId: 1, parentId: 3 }).message).toBe('ย้ายไปอยู่ใต้ตัวเองหรือลูกของตัวเองไม่ได้');
    });

    it('unchanged parent is always fine', () => {
        expect(checkPlacement(N, { machineId: 1, nodeId: 3, parentId: 2 }).ok).toBe(true);
    });
});

describe('descendantIds (cascade deactivate)', () => {
    it('all levels below, not the node itself, any status', () => {
        expect(descendantIds(N, 1).sort()).toEqual([2, 3, 4, 5]);
        expect(descendantIds(N, 2)).toEqual([3]);
        expect(descendantIds(N, 3)).toEqual([]);
    });
});

describe('copyPlan (copy components from another machine)', () => {
    it('active nodes only, parents before children, parent refs by source id', () => {
        const plan = copyPlan(N.filter((n) => n.machineId === 1));
        expect(plan.map((p) => p.sourceId)).toEqual([1, 2, 3, 6]);
        expect(plan.find((p) => p.sourceId === 3)).toEqual({ sourceId: 3, sourceParentId: 2, name: 'ซีลเพลา', componentTypeId: 8 });
        expect(plan.find((p) => p.sourceId === 1).sourceParentId).toBeNull();
    });

    it('skips the whole subtree under an inactive node', () => {
        const plan = copyPlan(N.filter((n) => n.machineId === 1));
        expect(plan.some((p) => p.sourceId === 4 || p.sourceId === 5)).toBe(false);
    });

    it('empty source → empty plan', () => {
        expect(copyPlan([])).toEqual([]);
    });
});
