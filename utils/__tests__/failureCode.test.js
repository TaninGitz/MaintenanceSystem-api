const { GROUPS, validateFailureCodeInput, pickOptions } = require('../failureCode');

describe('validateFailureCodeInput', () => {
    const base = { group: 'SYMPTOM', code: ' S-LEAK ', name: ' รั่ว ' };

    it('create: trims, needs group, dedupes component types', () => {
        expect(GROUPS).toEqual(['SYMPTOM', 'CAUSE', 'ACTION']);
        expect(validateFailureCodeInput({ ...base, componentTypeIds: [3, '5', 3] }, { create: true })).toEqual({
            ok: true,
            value: { group: 'SYMPTOM', code: 'S-LEAK', name: 'รั่ว', componentTypeIds: [3, 5] },
        });
    });

    it('no componentTypeIds = general code (empty list)', () => {
        expect(validateFailureCodeInput(base, { create: true }).value.componentTypeIds).toEqual([]);
        expect(validateFailureCodeInput({ ...base, componentTypeIds: [] }, { create: true }).value.componentTypeIds).toEqual([]);
    });

    it('create: group must be one of the 3 (exact case)', () => {
        const msg = 'กรุณาเลือกกลุ่ม (อาการ / สาเหตุ / การแก้ไข)';
        expect(validateFailureCodeInput({ ...base, group: undefined }, { create: true })).toEqual({ ok: false, message: msg });
        expect(validateFailureCodeInput({ ...base, group: 'symptom' }, { create: true })).toEqual({ ok: false, message: msg });
        expect(validateFailureCodeInput({ ...base, group: 'OTHER' }, { create: true }).ok).toBe(false);
    });

    it('update: group is ignored (cannot change after create)', () => {
        const r = validateFailureCodeInput({ ...base, group: 'CAUSE' }, { create: false });
        expect(r.ok).toBe(true);
        expect(r.value).not.toHaveProperty('group');
        expect(validateFailureCodeInput({ ...base, group: undefined }, { create: false }).ok).toBe(true);
    });

    it('reuses code/name rules of other masters', () => {
        expect(validateFailureCodeInput({ ...base, code: '' }, { create: true })).toEqual({ ok: false, message: 'กรุณากรอกรหัส' });
        expect(validateFailureCodeInput({ ...base, code: 'S LEAK' }, { create: true }).ok).toBe(false);
        expect(validateFailureCodeInput({ ...base, name: '' }, { create: true })).toEqual({ ok: false, message: 'กรุณากรอกชื่อ' });
    });

    it('rejects a non-array or bad ids', () => {
        const msg = 'ประเภท Component ไม่ถูกต้อง';
        expect(validateFailureCodeInput({ ...base, componentTypeIds: '3' }, { create: true })).toEqual({ ok: false, message: msg });
        expect(validateFailureCodeInput({ ...base, componentTypeIds: [0] }, { create: true }).ok).toBe(false);
        expect(validateFailureCodeInput({ ...base, componentTypeIds: [-1] }, { create: true }).ok).toBe(false);
        expect(validateFailureCodeInput({ ...base, componentTypeIds: [1.5] }, { create: true }).ok).toBe(false);
        expect(validateFailureCodeInput({ ...base, componentTypeIds: ['x'] }, { create: true }).ok).toBe(false);
        expect(validateFailureCodeInput({ ...base, componentTypeIds: [null] }, { create: true }).ok).toBe(false);
    });
});

describe('pickOptions (dropdown for a repair request — B6)', () => {
    // componentTypeIds = all links, including to deleted types (still "bound", not general)
    const C = [
        { id: 1, group: 'SYMPTOM', code: 'S-02', name: 'ไม่ทำงาน', status: 'use', componentTypeIds: [] },
        { id: 2, group: 'SYMPTOM', code: 'S-01', name: 'รั่ว', status: 'use', componentTypeIds: [10, 11] },
        { id: 3, group: 'SYMPTOM', code: 'S-03', name: 'ร้อนเกิน', status: 'use', componentTypeIds: [12] },
        { id: 4, group: 'SYMPTOM', code: 'S-04', name: 'เลิกใช้', status: 'inactive', componentTypeIds: [] },
        { id: 5, group: 'CAUSE', code: 'C-01', name: 'สึกหรอ', status: 'use', componentTypeIds: [] },
        { id: 6, group: 'SYMPTOM', code: 'S-05', name: 'ผูกกับประเภทที่ลบแล้ว', status: 'use', componentTypeIds: [99] },
    ];
    const codes = (rows) => rows.map((r) => r.code);

    it('no component type → general codes only', () => {
        expect(codes(pickOptions(C, { group: 'SYMPTOM', componentTypeId: null }))).toEqual(['S-02']);
        expect(codes(pickOptions(C, { group: 'SYMPTOM' }))).toEqual(['S-02']);
    });

    it('with a type → general + bound to it, sorted by code', () => {
        expect(codes(pickOptions(C, { group: 'SYMPTOM', componentTypeId: 10 }))).toEqual(['S-01', 'S-02']);
        expect(codes(pickOptions(C, { group: 'SYMPTOM', componentTypeId: 12 }))).toEqual(['S-02', 'S-03']);
    });

    it('filters by group and skips inactive', () => {
        expect(codes(pickOptions(C, { group: 'CAUSE', componentTypeId: 10 }))).toEqual(['C-01']);
        expect(codes(pickOptions(C, { group: 'ACTION', componentTypeId: 10 }))).toEqual([]);
    });

    it('a code bound only to a deleted type does not become general', () => {
        expect(codes(pickOptions(C, { group: 'SYMPTOM', componentTypeId: 10 }))).not.toContain('S-05');
        expect(codes(pickOptions(C, { group: 'SYMPTOM' }))).not.toContain('S-05');
    });

    it('does not mutate the input', () => {
        const copy = JSON.parse(JSON.stringify(C));
        pickOptions(C, { group: 'SYMPTOM', componentTypeId: 10 });
        expect(C).toEqual(copy);
    });
});
