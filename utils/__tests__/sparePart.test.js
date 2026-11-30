const { validateSparePartInput, parseSparePartRows, sparePartImportSummary, SPARE_PART_IMPORT_MAX, SPARE_PART_COLUMNS } = require('../sparePart');

describe('validateSparePartInput (B13a, spec §5.3)', () => {
    const base = { code: 'BRG-6205', name: 'ลูกปืน 6205-2RS', unit: 'ตัว' };

    it('accepts code / name / unit (trimmed) + component type links', () => {
        expect(validateSparePartInput({ code: ' BRG-6205 ', name: ' ลูกปืน ', unit: ' ตัว ', componentTypeIds: [2, '4', 2] })).toEqual({
            ok: true,
            value: { code: 'BRG-6205', name: 'ลูกปืน', unit: 'ตัว', componentTypeIds: [2, 4] },
        });
        expect(validateSparePartInput(base).value.componentTypeIds).toEqual([]);
    });

    it('part numbers may contain . _ - / (up to 30)', () => {
        for (const code of ['M8x20', 'SKF.6205/2RS', 'O_RING-12.5', 'A'.repeat(30)]) expect(validateSparePartInput({ ...base, code }).ok).toBe(true);
    });

    it('rejects bad codes with the allowed characters in the message', () => {
        const msg = 'รหัสอะไหล่ใช้ได้เฉพาะ A-Z, 0-9 และ . _ - / ไม่เกิน 30 ตัว';
        for (const code of ['A B', 'ลูกปืน', 'A'.repeat(31), 'A#1']) expect(validateSparePartInput({ ...base, code })).toEqual({ ok: false, message: msg });
        expect(validateSparePartInput({ ...base, code: '  ' })).toEqual({ ok: false, message: 'กรุณากรอกรหัส' });
    });

    it('name required ≤100, unit required ≤20', () => {
        expect(validateSparePartInput({ ...base, name: '' })).toEqual({ ok: false, message: 'กรุณากรอกชื่อ' });
        expect(validateSparePartInput({ ...base, name: 'ก'.repeat(101) })).toEqual({ ok: false, message: 'ชื่อต้องไม่เกิน 100 ตัวอักษร' });
        expect(validateSparePartInput({ ...base, unit: ' ' })).toEqual({ ok: false, message: 'กรุณากรอกหน่วย' });
        expect(validateSparePartInput({ ...base, unit: 'ก'.repeat(21) })).toEqual({ ok: false, message: 'หน่วยต้องไม่เกิน 20 ตัวอักษร' });
    });

    it('bad component type links', () => {
        expect(validateSparePartInput({ ...base, componentTypeIds: [0] })).toEqual({ ok: false, message: 'ประเภท Component ไม่ถูกต้อง' });
    });
});

describe('parseSparePartRows (B13a import — existing code = update name/unit)', () => {
    const existing = () =>
        new Map([
            ['brg-6205', { id: 1, code: 'BRG-6205', name: 'ลูกปืน 6205', unit: 'ตัว', status: 'use' }],
            ['belt-a42', { id: 2, code: 'BELT-A42', name: 'สายพาน A42', unit: 'เส้น', status: 'inactive' }],
        ]);

    it('new code → new', () => {
        const [r] = parseSparePartRows([{ row: 2, code: 'OR-12', name: 'โอริง 12', unit: 'ชิ้น' }], existing());
        expect(r).toEqual({ row: 2, code: 'OR-12', name: 'โอริง 12', unit: 'ชิ้น', id: null, status: 'new', changes: null, message: '' });
    });

    it('existing code (any case) → update with from→to of what changed; the stored code is kept', () => {
        const [r] = parseSparePartRows([{ row: 2, code: 'brg-6205', name: 'ลูกปืน 6205-2RS', unit: 'ตัว' }], existing());
        expect(r).toMatchObject({ code: 'BRG-6205', id: 1, status: 'update', changes: { name: { from: 'ลูกปืน 6205', to: 'ลูกปืน 6205-2RS' } }, message: '' });
    });

    it('existing code with nothing different → same', () => {
        const [r] = parseSparePartRows([{ row: 2, code: 'BRG-6205', name: ' ลูกปืน 6205 ', unit: 'ตัว' }], existing());
        expect(r).toMatchObject({ status: 'same', changes: null, message: 'ไม่มีการเปลี่ยนแปลง' });
    });

    it('an inactive part is updated but stays inactive (says so)', () => {
        const [r] = parseSparePartRows([{ row: 2, code: 'BELT-A42', name: 'สายพาน A42', unit: 'ม้วน' }], existing());
        expect(r).toMatchObject({ id: 2, status: 'update', changes: { unit: { from: 'เส้น', to: 'ม้วน' } }, message: 'ปิดใช้งานอยู่ — อัปเดตแต่ไม่เปิดใช้งาน' });
    });

    it('a number cell code is read as text', () => {
        const [r] = parseSparePartRows([{ row: 2, code: 6205, name: 'ลูกปืน', unit: 'ตัว' }], existing());
        expect(r).toMatchObject({ code: '6205', status: 'new' });
    });

    it('validation errors use the same messages as the form', () => {
        const out = parseSparePartRows(
            [
                { row: 2, code: 'A B', name: 'x', unit: 'ตัว' },
                { row: 3, code: 'X1', name: '', unit: 'ตัว' },
                { row: 4, code: 'X2', name: 'x', unit: null },
            ],
            existing()
        );
        expect(out.map((r) => r.status)).toEqual(['error', 'error', 'error']);
        expect(out[0].message).toMatch(/^รหัสอะไหล่ใช้ได้เฉพาะ/);
        expect(out[1].message).toBe('กรุณากรอกชื่อ');
        expect(out[2].message).toBe('กรุณากรอกหน่วย');
    });

    it('the same code twice in the file (any case) → later row error; a bad row claims nothing', () => {
        const out = parseSparePartRows(
            [
                { row: 2, code: 'X1', name: '', unit: 'ตัว' }, // error — does not claim X1
                { row: 3, code: 'x1', name: 'a', unit: 'ตัว' },
                { row: 4, code: 'X1', name: 'b', unit: 'ตัว' },
                { row: 5, code: 'BRG-6205', name: 'c', unit: 'ตัว' },
                { row: 6, code: 'brg-6205', name: 'd', unit: 'ตัว' },
            ],
            existing()
        );
        expect(out.map((r) => r.status)).toEqual(['error', 'new', 'error', 'update', 'error']);
        expect(out[2].message).toBe('รหัสซ้ำกับแถว 3');
        expect(out[4].message).toBe('รหัสซ้ำกับแถว 5');
    });
});

describe('summary / limits / columns', () => {
    it('counts by status', () => {
        expect(sparePartImportSummary([{ status: 'new' }, { status: 'update' }, { status: 'same' }, { status: 'error' }, { status: 'new' }])).toEqual({ total: 5, new: 2, update: 1, same: 1, error: 1 });
    });

    it('2000 rows max; import reads รหัส | ชื่อ | หน่วย (export adds status + types after them)', () => {
        expect(SPARE_PART_IMPORT_MAX).toBe(2000);
        expect(SPARE_PART_COLUMNS.map((c) => c.header)).toEqual(['รหัส', 'ชื่อ', 'หน่วย', 'สถานะ', 'ประเภท Component']);
    });
});
