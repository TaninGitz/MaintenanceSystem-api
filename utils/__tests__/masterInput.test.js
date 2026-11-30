const { validateCodeName } = require('../masterInput');

describe('validateCodeName (Department / Line master input)', () => {
    it('trims and accepts a normal code + Thai name', () => {
        expect(validateCodeName({ code: '  A1 ', name: ' Press ' })).toEqual({ ok: true, value: { code: 'A1', name: 'Press' } });
        expect(validateCodeName({ code: 'PROD-1_B', name: 'ฝ่ายผลิต 1' })).toEqual({ ok: true, value: { code: 'PROD-1_B', name: 'ฝ่ายผลิต 1' } });
    });

    it('requires both fields', () => {
        expect(validateCodeName({ code: '', name: 'x' })).toEqual({ ok: false, message: 'กรุณากรอกรหัส' });
        expect(validateCodeName({ code: '   ', name: 'x' }).ok).toBe(false);
        expect(validateCodeName({ code: 'A1', name: '  ' })).toEqual({ ok: false, message: 'กรุณากรอกชื่อ' });
        expect(validateCodeName({}).ok).toBe(false);
    });

    it('code: letters/digits/-/_ only, max 20 (shown on QR labels and reports)', () => {
        expect(validateCodeName({ code: 'A 1', name: 'x' }).message).toBe('รหัสใช้ได้เฉพาะ A-Z, 0-9, - และ _ ไม่เกิน 20 ตัว');
        expect(validateCodeName({ code: 'ไลน์1', name: 'x' }).ok).toBe(false);
        expect(validateCodeName({ code: 'A'.repeat(20), name: 'x' }).ok).toBe(true);
        expect(validateCodeName({ code: 'A'.repeat(21), name: 'x' }).ok).toBe(false);
    });

    it('name: max 100', () => {
        expect(validateCodeName({ code: 'A1', name: 'ก'.repeat(100) }).ok).toBe(true);
        expect(validateCodeName({ code: 'A1', name: 'ก'.repeat(101) })).toEqual({ ok: false, message: 'ชื่อต้องไม่เกิน 100 ตัวอักษร' });
    });

    it('non-string input is rejected, not coerced', () => {
        expect(validateCodeName({ code: 123, name: 'x' }).ok).toBe(false);
        expect(validateCodeName({ code: 'A1', name: ['x'] }).ok).toBe(false);
    });
});

describe('validateName (name-only masters: ComponentType ≤50, Component ≤100)', () => {
    const { validateName } = require('../masterInput');
    it('trims, requires, caps length', () => {
        expect(validateName({ name: ' Valve ' }, 50)).toEqual({ ok: true, value: { name: 'Valve' } });
        expect(validateName({ name: ' ' }, 50)).toEqual({ ok: false, message: 'กรุณากรอกชื่อ' });
        expect(validateName({ name: 'ก'.repeat(51) }, 50)).toEqual({ ok: false, message: 'ชื่อต้องไม่เกิน 50 ตัวอักษร' });
        expect(validateName({ name: 5 }, 50).ok).toBe(false);
    });
});

describe('parseIdList (component type links — FailureCode B4c, SparePart B13a)', () => {
    const { parseIdList } = require('../masterInput');

    it('missing → empty list; ids as numbers or digit strings; duplicates dropped, order kept', () => {
        expect(parseIdList(undefined)).toEqual({ ok: true, ids: [] });
        expect(parseIdList(null)).toEqual({ ok: true, ids: [] });
        expect(parseIdList([3, '5', 3])).toEqual({ ok: true, ids: [3, 5] });
    });

    it('rejects a non-array and anything that is not a positive integer', () => {
        for (const raw of ['3', 3, {}, [0], [-1], [1.5], ['x'], [null]]) expect(parseIdList(raw).ok).toBe(false);
    });
});
