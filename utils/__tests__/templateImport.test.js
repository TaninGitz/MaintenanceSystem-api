const {
    TEMPLATE_COLUMNS, TEMPLATE_IMPORT_MAX, parseTemplateRows, templateImportSummary, templateExportRows, templateStamp,
} = require('../templateImport');
const { nameKey } = require('../machineImport');
const { typeKey } = require('../failureCodeImport');

const MODELS = new Map(
    [
        { id: 1, name: 'Press 200T', status: 'use' },
        { id: 2, name: 'Washer', status: 'use' },
        { id: 3, name: 'Old Model', status: 'inactive' },
    ].map((m) => [nameKey(m.name), m]),
);
const TYPES = new Map(
    [
        { id: 10, name: 'Pump', status: 'use' },
        { id: 11, name: 'Seal', status: 'use' },
        { id: 12, name: 'Motor', status: 'use' },
        { id: 13, name: 'Gone', status: 'delete' },
    ].map((t) => [typeKey(t.name), t]),
);
const T = '2026-12-01T00:00:00.000Z';
const node = (id, parentId, name, type, status = 'use', modelId = 1) => ({
    id, modelId, parentId, name, status, updatedAt: T,
    componentTypeId: type ? [...TYPES.values()].find((t) => t.name === type).id : null,
    typeName: type ?? null,
    typeStatus: type ? [...TYPES.values()].find((t) => t.name === type).status : null,
});
// Press 200T: Hydraulic > Pump > Seal · Motor > Fan (type deleted) · Cooling (inactive)
const NODES = [
    node(101, null, 'Hydraulic', null),
    node(102, 101, 'Pump', 'Pump'),
    node(103, 102, 'Seal', 'Seal'),
    node(104, null, 'Motor', 'Motor'),
    node(105, null, 'Cooling', null, 'inactive'),
    node(106, 104, 'Fan', 'Gone'),
];
const ctx = { models: MODELS, nodes: NODES, types: TYPES };
const row = (n, model, l1, l2, l3, type) => ({ row: n, model, l1, l2, l3, type });
// The export of Press 200T, as import input.
const EXPORTED = [
    row(2, 'Press 200T', 'Hydraulic', '', '', ''),
    row(3, 'Press 200T', 'Hydraulic', 'Pump', '', 'Pump'),
    row(4, 'Press 200T', 'Hydraulic', 'Pump', 'Seal', 'Seal'),
    row(5, 'Press 200T', 'Motor', '', '', 'Motor'),
    row(6, 'Press 200T', 'Motor', 'Fan', '', 'Gone (ลบแล้ว)'),
];
const fileRows = (rows) => rows.filter((r) => r.row != null);
const extraRows = (rows) => rows.filter((r) => r.row == null);

describe('constants', () => {
    it('columns: model + 3 levels + type (export = import template)', () => {
        expect(TEMPLATE_COLUMNS.map((c) => c.key)).toEqual(['model', 'l1', 'l2', 'l3', 'type']);
        expect(TEMPLATE_IMPORT_MAX).toBe(2000);
    });
});

describe('templateExportRows', () => {
    it('active nodes with active ancestry, sorted by model then path; deleted type marked', () => {
        const out = templateExportRows([...MODELS.values()], NODES);
        expect(out).toEqual([
            { model: 'Press 200T', l1: 'Hydraulic', l2: '', l3: '', type: '' },
            { model: 'Press 200T', l1: 'Hydraulic', l2: 'Pump', l3: '', type: 'Pump' },
            { model: 'Press 200T', l1: 'Hydraulic', l2: 'Pump', l3: 'Seal', type: 'Seal' },
            { model: 'Press 200T', l1: 'Motor', l2: '', l3: '', type: 'Motor' },
            { model: 'Press 200T', l1: 'Motor', l2: 'Fan', l3: '', type: 'Gone (ลบแล้ว)' },
        ]);
    });

    it('a child under an inactive parent is not exported', () => {
        const out = templateExportRows([...MODELS.values()], [...NODES, node(107, 105, 'Fan2', null)]);
        expect(out.some((r) => r.l2 === 'Fan2')).toBe(false);
    });
});

describe('parseTemplateRows — round trip', () => {
    it('export → import: every row same, nothing deactivated', () => {
        const rows = parseTemplateRows(EXPORTED, ctx);
        expect(rows.map((r) => r.status)).toEqual(['same', 'same', 'same', 'same', 'same']);
        expect(extraRows(rows)).toEqual([]);
        expect(rows[2]).toMatchObject({ modelName: 'Press 200T', modelId: 1, path: ['Hydraulic', 'Pump', 'Seal'], id: 103, typeName: 'Seal' });
    });

    it('a model not in the file is not touched (no rows for it)', () => {
        const other = [...NODES, node(201, null, 'Tank', null, 'use', 2)];
        const rows = parseTemplateRows(EXPORTED, { ...ctx, nodes: other });
        expect(rows.some((r) => r.modelId === 2)).toBe(false);
    });
});

describe('parseTemplateRows — changes', () => {
    it('type changed → update with from/to', () => {
        const input = EXPORTED.map((r) => (r.row === 5 ? { ...r, type: 'Pump' } : r));
        const r = parseTemplateRows(input, ctx).find((x) => x.row === 5);
        expect(r).toMatchObject({ status: 'update', id: 104, typeId: 10, changes: { type: { from: 'Motor', to: 'Pump' } } });
    });

    it('type cleared → update to none', () => {
        const input = EXPORTED.map((r) => (r.row === 5 ? { ...r, type: '' } : r));
        const r = parseTemplateRows(input, ctx).find((x) => x.row === 5);
        expect(r).toMatchObject({ status: 'update', typeId: null, changes: { type: { from: 'Motor', to: '' } } });
    });

    it('spelling of a name changed (case only) → update name, same node', () => {
        const input = EXPORTED.map((r) => (r.row === 5 ? { ...r, l1: 'MOTOR' } : r.row === 6 ? { ...r, l1: 'MOTOR' } : r));
        const r = parseTemplateRows(input, ctx).find((x) => x.row === 5);
        expect(r).toMatchObject({ status: 'update', id: 104, changes: { name: { from: 'Motor', to: 'MOTOR' } } });
    });

    it('a node not in the file → deactivated, with everything under it', () => {
        const input = EXPORTED.filter((r) => r.row !== 3 && r.row !== 4);
        const extra = extraRows(parseTemplateRows(input, ctx));
        expect(extra.map((r) => r.id).sort()).toEqual([102, 103]);
        for (const r of extra) {
            expect(r).toMatchObject({ status: 'update', changes: { status: { from: 'use', to: 'inactive' } } });
            expect(r.message).toBe('ไม่มีในไฟล์ — ปิดใช้งาน');
        }
        expect(extra.find((r) => r.id === 103).path).toEqual(['Hydraulic', 'Pump', 'Seal']);
    });

    it('an inactive node in the file → reactivated', () => {
        const rows = parseTemplateRows([...EXPORTED, row(7, 'Press 200T', 'Cooling', '', '', '')], ctx);
        expect(rows.find((x) => x.row === 7)).toMatchObject({ status: 'update', id: 105, changes: { status: { from: 'inactive', to: 'use' } } });
    });

    it('a new node under an existing one → new, parent known', () => {
        const rows = parseTemplateRows([...EXPORTED, row(7, 'Press 200T', 'Hydraulic', 'Valve', '', 'Pump')], ctx);
        expect(rows.find((x) => x.row === 7)).toMatchObject({ status: 'new', id: null, path: ['Hydraulic', 'Valve'], typeId: 10 });
        expect(extraRows(rows)).toEqual([]);
    });

    it('a parent without its own row: created for it (no type), shown as an extra row', () => {
        const rows = parseTemplateRows([...EXPORTED, row(7, 'Press 200T', 'Lube', 'Oil pump', '', 'Pump')], ctx);
        expect(rows.find((x) => x.row === 7)).toMatchObject({ status: 'new', path: ['Lube', 'Oil pump'] });
        const [p] = extraRows(rows);
        expect(p).toMatchObject({ row: null, status: 'new', path: ['Lube'], typeId: null, newType: null, message: 'จุดแม่ — สร้างให้ (ไม่มีประเภท)' });
    });

    it('a parent without its own row that exists: kept as is (type untouched, no extra row)', () => {
        const input = EXPORTED.filter((r) => r.row !== 2 && r.row !== 3);
        const rows = parseTemplateRows(input, ctx);
        expect(extraRows(rows)).toEqual([]);
    });

    it('an inactive parent without its own row → reactivated as an extra row', () => {
        const rows = parseTemplateRows([...EXPORTED, row(7, 'Press 200T', 'Cooling', 'Fan', '', '')], ctx);
        const [p] = extraRows(rows);
        expect(p).toMatchObject({ row: null, status: 'update', id: 105, changes: { status: { from: 'inactive', to: 'use' } }, message: 'จุดแม่ — เปิดใช้งานกลับ' });
        expect(rows.find((x) => x.row === 7)).toMatchObject({ status: 'new' });
    });
});

describe('parseTemplateRows — types', () => {
    it('unknown type → new type (first spelling wins), counted once', () => {
        const rows = parseTemplateRows(
            [...EXPORTED, row(7, 'Press 200T', 'A', '', '', 'Gear  Box'), row(8, 'Press 200T', 'B', '', '', 'gear box')],
            ctx,
        );
        expect(rows.find((x) => x.row === 7)).toMatchObject({ status: 'new', typeId: null, newType: 'Gear Box', typeName: 'Gear Box' });
        expect(rows.find((x) => x.row === 8)).toMatchObject({ newType: 'Gear Box' });
        expect(templateImportSummary(rows).newTypes).toEqual(['Gear Box']);
    });

    it('a deleted type by name → error', () => {
        const [r] = parseTemplateRows([row(2, 'Washer', 'A', '', '', 'Gone')], ctx);
        expect(r).toMatchObject({ status: 'error', message: 'ประเภท "Gone" ถูกลบไปแล้ว — แก้ชื่อในไฟล์ หรือใช้ประเภทอื่น' });
    });

    it('"X (ลบแล้ว)" keeps the node\'s current deleted type; on a new node it is an error', () => {
        const [r] = parseTemplateRows([row(2, 'Washer', 'A', '', '', 'Gone (ลบแล้ว)')], ctx);
        expect(r).toMatchObject({ status: 'error', message: 'ประเภท "Gone" ถูกลบไปแล้ว — แก้ชื่อในไฟล์ หรือใช้ประเภทอื่น' });
    });

    it('type name too long → error', () => {
        const [r] = parseTemplateRows([row(2, 'Washer', 'A', '', '', 'x'.repeat(51))], ctx);
        expect(r).toMatchObject({ status: 'error', message: 'ชื่อประเภท Component ต้องไม่เกิน 50 ตัวอักษร' });
    });
});

describe('parseTemplateRows — models', () => {
    it('an unknown model → new model; every node new', () => {
        const rows = parseTemplateRows([row(2, 'Komatsu  500', 'Frame', '', '', ''), row(3, 'komatsu 500', 'Frame', 'Bolt', '', '')], ctx);
        expect(rows.map((r) => [r.status, r.newModel, r.modelId])).toEqual([
            ['new', 'Komatsu 500', null],
            ['new', 'Komatsu 500', null],
        ]);
        expect(templateImportSummary(rows).newModels).toEqual(['Komatsu 500']);
    });

    it('an inactive model → error', () => {
        const [r] = parseTemplateRows([row(2, 'Old Model', 'A', '', '', '')], ctx);
        expect(r).toMatchObject({ status: 'error', message: 'รุ่น "Old Model" ปิดใช้งานอยู่' });
    });

    it('model name too long → error', () => {
        const [r] = parseTemplateRows([row(2, 'x'.repeat(101), 'A', '', '', '')], ctx);
        expect(r).toMatchObject({ status: 'error', message: 'ชื่อรุ่นต้องไม่เกิน 100 ตัวอักษร' });
    });
});

describe('parseTemplateRows — row errors', () => {
    it.each([
        [row(2, '', 'A', '', '', ''), 'กรุณากรอกรุ่น'],
        [row(2, 'Washer', '', '', '', ''), 'กรุณากรอกชั้น 1'],
        [row(2, 'Washer', '', 'B', '', ''), 'กรุณากรอกชั้น 1'],
        [row(2, 'Washer', 'A', '', 'C', ''), 'กรุณากรอกชั้น 2 ก่อนชั้น 3'],
        [row(2, 'Washer', 'A', 'x'.repeat(101), '', ''), 'ชื่อต้องไม่เกิน 100 ตัวอักษร'],
    ])('%o → %s', (input, message) => {
        const [r] = parseTemplateRows([input], ctx);
        expect(r).toMatchObject({ status: 'error', message });
    });

    it('the same path twice in a model (case / spaces ignored) → second is an error', () => {
        const rows = parseTemplateRows([row(2, 'Washer', 'Tank', '', '', ''), row(3, 'washer', ' tank ', '', '', '')], ctx);
        expect(rows[1]).toMatchObject({ status: 'error', message: 'ซ้ำกับแถว 2' });
    });

    it('one bad row skips its whole model (nothing deactivated); other models go ahead', () => {
        const input = [
            row(2, 'Press 200T', 'Hydraulic', '', '', ''),
            row(3, 'Press 200T', 'Hydraulic', '', 'X', ''),
            row(4, 'Washer', 'Tank', '', '', ''),
        ];
        const rows = parseTemplateRows(input, ctx);
        expect(rows.find((r) => r.row === 2)).toMatchObject({ status: 'error', message: 'รุ่นนี้มีแถวผิด (แถว 3) — ไม่ได้นำเข้ารุ่นนี้' });
        expect(rows.find((r) => r.row === 3)).toMatchObject({ status: 'error', message: 'กรุณากรอกชั้น 2 ก่อนชั้น 3' });
        expect(rows.find((r) => r.row === 4)).toMatchObject({ status: 'new' });
        expect(extraRows(rows)).toEqual([]);
    });

    it('two active siblings with the same name in the template → the model is skipped', () => {
        const dup = [...NODES, node(108, null, 'motor', null)];
        const rows = parseTemplateRows(EXPORTED, { ...ctx, nodes: dup });
        for (const r of fileRows(rows)) expect(r).toMatchObject({ status: 'error', message: 'แม่แบบของรุ่นนี้มีชื่อซ้ำ "Motor" — แก้ในหน้าจอก่อน' });
        expect(extraRows(rows)).toEqual([]);
    });
});

describe('templateImportSummary', () => {
    it('counts statuses, extra rows included; deactivations counted apart', () => {
        const input = [...EXPORTED.filter((r) => r.row !== 4), row(7, 'Press 200T', 'Lube', 'Oil', '', 'Oil type')];
        const s = templateImportSummary(parseTemplateRows(input, ctx));
        expect(s).toEqual({ total: 7, new: 2, update: 1, same: 4, error: 0, deactivate: 1, newModels: [], newTypes: ['Oil type'] });
    });
});

describe('templateStamp', () => {
    it('changes when a node is added or edited; ignores order', () => {
        const base = templateStamp(NODES);
        expect(templateStamp([...NODES].reverse())).toBe(base);
        expect(templateStamp([...NODES, node(109, null, 'X', null)])).not.toBe(base);
        expect(templateStamp(NODES.map((n) => (n.id === 101 ? { ...n, updatedAt: '2026-12-02T00:00:00.000Z' } : n)))).not.toBe(base);
    });
});
