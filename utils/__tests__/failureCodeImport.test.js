const { parseGroup, parseTypeNames, parseFailureCodeRows, failureCodeImportSummary, FC_COLUMNS, FC_IMPORT_MAX } = require('../failureCodeImport');

// types: Map<normalised name, { id, name, status }> · existing: Map<lower code, row>
const typeMap = (list) => new Map(list.map((t) => [t.name.toLowerCase(), t]));
const TYPES = typeMap([
    { id: 1, name: 'Pump', status: 'use' },
    { id: 2, name: 'Seal', status: 'use' },
    { id: 3, name: 'Valve', status: 'use' },
    { id: 9, name: 'Boiler', status: 'delete' },
]);
const S04 = { id: 40, group: 'SYMPTOM', code: 'S-04', name: 'รั่ว', status: 'use', updatedAt: '2026-12-01T00:00:00.000Z', typeNames: ['Pump', 'Seal'] };
const C01 = { id: 50, group: 'CAUSE', code: 'C-01', name: 'สึกหรอ', status: 'inactive', updatedAt: '2026-12-01T00:00:00.000Z', typeNames: [] };
const EXISTING = new Map([
    ['s-04', S04],
    ['c-01', C01],
]);
const ctx = { existing: EXISTING, types: TYPES };
const row = (n, group, code, name, types) => ({ row: n, group, code, name, types });

describe('parseGroup', () => {
    it('accepts the Thai labels and the codes, any case / spaces', () => {
        expect(parseGroup('อาการ')).toBe('SYMPTOM');
        expect(parseGroup(' สาเหตุ ')).toBe('CAUSE');
        expect(parseGroup('การแก้ไข')).toBe('ACTION');
        expect(parseGroup('symptom')).toBe('SYMPTOM');
        expect(parseGroup('Action')).toBe('ACTION');
    });
    it('anything else is null', () => {
        expect(parseGroup('')).toBeNull();
        expect(parseGroup(null)).toBeNull();
        expect(parseGroup('อาการเสีย')).toBeNull();
    });
});

describe('parseTypeNames', () => {
    it('splits on , or Thai comma, trims, collapses spaces, drops duplicates (case-insensitive)', () => {
        expect(parseTypeNames(' Pump ,  Seal，pump ')).toEqual(['Pump', 'Seal']);
        expect(parseTypeNames('Hydraulic   Unit')).toEqual(['Hydraulic Unit']);
    });
    it('blank / "ทั่วไป" = no links', () => {
        expect(parseTypeNames('')).toEqual([]);
        expect(parseTypeNames(null)).toEqual([]);
        expect(parseTypeNames('ทั่วไป')).toEqual([]);
    });
    it('skips "(ลบแล้ว)" names from an export — those links are kept by the API anyway', () => {
        expect(parseTypeNames('Pump, Boiler (ลบแล้ว)')).toEqual(['Pump']);
    });
});

describe('parseFailureCodeRows', () => {
    it('new code: group label → key, type names → the stored spelling', () => {
        const [r] = parseFailureCodeRows([row(2, 'อาการ', 'S-10', 'สั่น', 'pump, VALVE')], ctx);
        expect(r).toMatchObject({ status: 'new', group: 'SYMPTOM', code: 'S-10', name: 'สั่น', typeNames: ['Pump', 'Valve'], newTypes: [], id: null });
    });

    it('existing code (any case): same when name + type set match (order / case ignored)', () => {
        const [r] = parseFailureCodeRows([row(2, 'SYMPTOM', 's-04', 'รั่ว', 'seal, Pump')], ctx);
        expect(r).toMatchObject({ status: 'same', code: 'S-04', id: 40, message: 'ไม่มีการเปลี่ยนแปลง' });
    });

    it('existing code: update name and links, from → to; the file is the truth (blank = general)', () => {
        const [a, b] = parseFailureCodeRows(
            [row(2, 'อาการ', 'S-04', 'รั่วซึม', 'Pump, Seal'), row(3, 'อาการ', 'S-04x', 'x', '')],
            { ...ctx, existing: new Map([...EXISTING, ['s-04x', { ...S04, id: 41, code: 'S-04X', name: 'x' }]]) },
        );
        expect(a).toMatchObject({ status: 'update', id: 40, updatedAt: S04.updatedAt, changes: { name: { from: 'รั่ว', to: 'รั่วซึม' } } });
        expect(a.changes.types).toBeUndefined();
        expect(b).toMatchObject({ status: 'update', code: 'S-04X', changes: { types: { from: 'Pump, Seal', to: 'ทั่วไป' } } });
    });

    it('inactive code updates but stays inactive (said in the message)', () => {
        const [r] = parseFailureCodeRows([row(2, 'สาเหตุ', 'C-01', 'สึกหรอ', 'Pump')], ctx);
        expect(r).toMatchObject({ status: 'update', changes: { types: { from: 'ทั่วไป', to: 'Pump' } } });
        expect(r.message).toMatch(/ปิดใช้งานอยู่/);
    });

    it('group cannot change → error', () => {
        const [r] = parseFailureCodeRows([row(2, 'สาเหตุ', 'S-04', 'รั่ว', 'Pump, Seal')], ctx);
        expect(r.status).toBe('error');
        expect(r.message).toMatch(/กลุ่มแก้ไม่ได้.*อาการ/);
    });

    it('bad group / code / name → error', () => {
        const rows = parseFailureCodeRows([row(2, 'อาการเสีย', 'S-11', 'a', ''), row(3, 'อาการ', 'S 11', 'a', ''), row(4, 'อาการ', 'S-12', '', '')], ctx);
        expect(rows.map((r) => r.status)).toEqual(['error', 'error', 'error']);
        expect(rows[0].message).toMatch(/กลุ่ม/);
        expect(rows[1].message).toMatch(/รหัส/);
        expect(rows[2].message).toMatch(/ชื่อ/);
    });

    it('a code twice in the file (any case) → the later row is an error', () => {
        const rows = parseFailureCodeRows([row(2, 'อาการ', 'S-20', 'a', ''), row(3, 'อาการ', 's-20', 'b', '')], ctx);
        expect(rows[0].status).toBe('new');
        expect(rows[1]).toMatchObject({ status: 'error', message: 'รหัสซ้ำกับแถว 2' });
    });

    it('unknown type names become new types (once per name, first spelling wins)', () => {
        const rows = parseFailureCodeRows([row(2, 'อาการ', 'S-30', 'a', 'Pump, Gear box'), row(3, 'อาการ', 'S-31', 'b', 'gear   BOX')], ctx);
        expect(rows[0]).toMatchObject({ status: 'new', typeNames: ['Pump', 'Gear box'], newTypes: ['Gear box'] });
        expect(rows[1]).toMatchObject({ status: 'new', typeNames: ['Gear box'], newTypes: ['Gear box'] });
        expect(failureCodeImportSummary(rows).newTypes).toEqual(['Gear box']);
    });

    it('a name of a deleted type → error (no second type of the same name)', () => {
        const [r] = parseFailureCodeRows([row(2, 'อาการ', 'S-40', 'a', 'boiler')], ctx);
        expect(r.status).toBe('error');
        expect(r.message).toMatch(/Boiler.*ถูกลบ/);
    });

    it('a new type name longer than 50 → error', () => {
        const [r] = parseFailureCodeRows([row(2, 'อาการ', 'S-41', 'a', 'x'.repeat(51))], ctx);
        expect(r.status).toBe('error');
        expect(r.message).toMatch(/50/);
    });
});

describe('failureCodeImportSummary', () => {
    it('counts each status; new types only from rows that will be written', () => {
        const rows = parseFailureCodeRows(
            [row(2, 'อาการ', 'S-50', 'a', 'Motor X'), row(3, 'อาการ', 'S-04', 'รั่ว', 'Pump, Seal'), row(4, 'สาเหตุ', 'S-04', 'x', 'Only Here')],
            ctx,
        );
        expect(failureCodeImportSummary(rows)).toEqual({ total: 3, new: 1, update: 0, same: 1, error: 1, newTypes: ['Motor X'] });
    });
});

describe('columns', () => {
    it('export columns; the import reads the first four', () => {
        expect(FC_COLUMNS.map((c) => c.header)).toEqual(['กลุ่ม', 'รหัส', 'ชื่อ', 'ประเภท Component', 'สถานะ']);
        expect(FC_IMPORT_MAX).toBe(2000);
    });
});
