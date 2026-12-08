const { parseMachineRows, machineImportSummary, MACHINE_COLUMNS, MACHINE_IMPORT_MAX, nameKey } = require('../machineImport');

const LINES = new Map(
    [
        { id: 1, code: 'SG', name: 'Stamping', status: 'use' },
        { id: 2, code: 'WD', name: 'Welding', status: 'use' },
        { id: 3, code: 'OLD', name: 'Old line', status: 'delete' },
    ].map((l) => [l.code.toLowerCase(), l]),
);
const MODELS = new Map(
    [
        { id: 10, name: 'AIDA-200', status: 'use', templateCount: 14 },
        { id: 11, name: 'Washer W', status: 'use', templateCount: 0 },
        { id: 12, name: 'Retired X', status: 'inactive', templateCount: 5 },
    ].map((m) => [nameKey(m.name), m]),
);
const N2 = { id: 100, code: 'MC-N2', name: 'Press 200T', lineCode: 'SG', modelId: 10, modelName: 'AIDA-200', status: 'use', updatedAt: '2026-12-01T00:00:00.000Z' };
const R1 = { id: 101, code: 'MC-R1', name: 'Old press', lineCode: 'SG', modelId: 12, modelName: 'Retired X', status: 'inactive', updatedAt: '2026-12-01T00:00:00.000Z' };
const EXISTING = new Map([
    ['mc-n2', N2],
    ['mc-r1', R1],
]);
const ctx = { existing: EXISTING, lines: LINES, models: MODELS };
const row = (n, code, name, line, model) => ({ row: n, code, name, line, model });

describe('parseMachineRows — new machines', () => {
    it('new: line / model resolved (any case), template node count from the model', () => {
        const [r] = parseMachineRows([row(2, 'MC-N9', 'Press 300T', 'sg', 'aida-200')], ctx);
        expect(r).toMatchObject({ status: 'new', code: 'MC-N9', name: 'Press 300T', lineCode: 'SG', lineId: 1, modelName: 'AIDA-200', modelId: 10, templateCount: 14, newModel: null, id: null });
        expect(r.message).toBe('ได้โครงสร้าง Component 14 จุดจากแม่แบบของรุ่น');
    });

    it('new without a model / with a model that has no template: no structure, said so', () => {
        const [a, b] = parseMachineRows([row(2, 'MC-X1', 'a', 'SG', ''), row(3, 'MC-X2', 'b', 'SG', 'Washer W')], ctx);
        expect(a).toMatchObject({ status: 'new', modelId: null, modelName: '', templateCount: 0, message: '' });
        expect(b).toMatchObject({ status: 'new', modelId: 11, templateCount: 0, message: 'รุ่นนี้ยังไม่มีแม่แบบ — ยังไม่มีโครงสร้าง Component' });
    });

    it('unknown model name → new model (first spelling wins), no template yet', () => {
        const rows = parseMachineRows([row(2, 'MC-X3', 'a', 'SG', 'Komatsu  500'), row(3, 'MC-X4', 'b', 'WD', 'komatsu 500')], ctx);
        expect(rows[0]).toMatchObject({ status: 'new', modelName: 'Komatsu 500', modelId: null, newModel: 'Komatsu 500', templateCount: 0 });
        expect(rows[0].message).toMatch(/รุ่นใหม่/);
        expect(rows[1]).toMatchObject({ modelName: 'Komatsu 500', newModel: 'Komatsu 500' });
        expect(machineImportSummary(rows).newModels).toEqual(['Komatsu 500']);
    });
});

describe('parseMachineRows — existing machines', () => {
    it('same when name, line and model match (case-insensitive code / line / model)', () => {
        const [r] = parseMachineRows([row(2, 'mc-n2', 'Press 200T', 'sg', 'AIDA-200')], ctx);
        expect(r).toMatchObject({ status: 'same', id: 100, code: 'MC-N2', message: 'ไม่มีการเปลี่ยนแปลง' });
    });

    it('update name, move line, change the model label — from → to each', () => {
        const [r] = parseMachineRows([row(2, 'MC-N2', 'Press 200T No.2', 'WD', 'Washer W')], ctx);
        expect(r).toMatchObject({ status: 'update', id: 100, updatedAt: N2.updatedAt, lineId: 2, modelId: 11 });
        expect(r.changes).toEqual({
            name: { from: 'Press 200T', to: 'Press 200T No.2' },
            line: { from: 'SG', to: 'WD' },
            model: { from: 'AIDA-200', to: 'Washer W' },
        });
        expect(r.message).toBe('เปลี่ยนแค่ป้ายรุ่น — โครงสร้าง Component เดิมคงไว้');
    });

    it('blank model = no model (the file is the truth)', () => {
        const [r] = parseMachineRows([row(2, 'MC-N2', 'Press 200T', 'SG', '')], ctx);
        expect(r).toMatchObject({ status: 'update', modelId: null, changes: { model: { from: 'AIDA-200', to: '' } } });
    });

    it('an inactive machine updates but stays inactive', () => {
        const [r] = parseMachineRows([row(2, 'MC-R1', 'Old press 2', 'SG', 'Retired X')], ctx);
        expect(r.status).toBe('update');
        expect(r.message).toMatch(/ปิดใช้งานอยู่/);
    });

    it('an inactive model is fine only when the machine already has it', () => {
        const [keep, take] = parseMachineRows([row(2, 'MC-R1', 'Old press', 'SG', 'retired x'), row(3, 'MC-N2', 'Press 200T', 'SG', 'Retired X')], ctx);
        expect(keep.status).toBe('same');
        expect(take.status).toBe('error');
        expect(take.message).toMatch(/Retired X.*ปิดใช้งาน/);
    });
});

describe('parseMachineRows — errors', () => {
    it('unknown or closed line', () => {
        const [a, b, c] = parseMachineRows([row(2, 'MC-E1', 'a', 'XX', ''), row(3, 'MC-E2', 'a', 'old', ''), row(4, 'MC-E3', 'a', '', '')], ctx);
        expect(a).toMatchObject({ status: 'error', message: 'ไม่พบไลน์ "XX"' });
        expect(b).toMatchObject({ status: 'error', message: 'ไลน์ "OLD" ถูกลบไปแล้ว' });
        expect(c).toMatchObject({ status: 'error', message: 'กรุณากรอกรหัสไลน์' });
    });

    it('bad code / name, model name too long', () => {
        const rows = parseMachineRows([row(2, 'MC 1', 'a', 'SG', ''), row(3, 'MC-2', '', 'SG', ''), row(4, 'MC-3', 'a', 'SG', 'm'.repeat(101))], ctx);
        expect(rows.map((r) => r.status)).toEqual(['error', 'error', 'error']);
        expect(rows[0].message).toMatch(/รหัส/);
        expect(rows[1].message).toMatch(/ชื่อ/);
        expect(rows[2].message).toMatch(/100/);
    });

    it('a code twice in the file → the later row; an error row creates no model', () => {
        const rows = parseMachineRows([row(2, 'MC-D1', 'a', 'SG', ''), row(3, 'mc-d1', 'b', 'SG', ''), row(4, 'MC-D2', 'c', 'XX', 'Brand New')], ctx);
        expect(rows[1]).toMatchObject({ status: 'error', message: 'รหัสซ้ำกับแถว 2' });
        expect(machineImportSummary(rows)).toEqual({ total: 3, new: 1, update: 0, same: 0, error: 2, newModels: [] });
    });
});

describe('columns', () => {
    it('export columns; the import reads the first four', () => {
        expect(MACHINE_COLUMNS.map((c) => c.header)).toEqual(['รหัสเครื่อง', 'ชื่อ', 'รหัสไลน์', 'รุ่น', 'สถานะ']);
        expect(MACHINE_IMPORT_MAX).toBe(2000);
    });
});
