const { validateMachineInput } = require('../masterInput');

describe('validateMachineInput (B4a)', () => {
    it('code + name like other masters, model optional (blank → null)', () => {
        expect(validateMachineInput({ code: ' M-PRESS-03 ', name: ' Press 200T ', model: '' })).toEqual({
            ok: true,
            value: { code: 'M-PRESS-03', name: 'Press 200T', model: null },
        });
        expect(validateMachineInput({ code: 'M-PRESS-03', name: 'Press', model: ' AIDA NC1-200 ' }).value.model).toBe('AIDA NC1-200');
        expect(validateMachineInput({ code: 'M-PRESS-03', name: 'Press' }).value.model).toBeNull();
    });

    it('reuses code/name rules', () => {
        expect(validateMachineInput({ code: 'M PRESS', name: 'x' }).ok).toBe(false);
        expect(validateMachineInput({ code: 'M-1', name: '' })).toEqual({ ok: false, message: 'กรุณากรอกชื่อ' });
    });

    it('model max 100, must be text', () => {
        expect(validateMachineInput({ code: 'M-1', name: 'x', model: 'ก'.repeat(100) }).ok).toBe(true);
        expect(validateMachineInput({ code: 'M-1', name: 'x', model: 'ก'.repeat(101) })).toEqual({ ok: false, message: 'รุ่นต้องไม่เกิน 100 ตัวอักษร' });
        expect(validateMachineInput({ code: 'M-1', name: 'x', model: 200 }).ok).toBe(false);
    });
});
