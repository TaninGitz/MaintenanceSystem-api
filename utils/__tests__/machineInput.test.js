const { validateMachineInput } = require('../masterInput');

describe('validateMachineInput (B4a, model → modelId in B14a)', () => {
    it('code + name like other masters, modelId optional (blank / missing → null)', () => {
        expect(validateMachineInput({ code: ' M-PRESS-03 ', name: ' Press 200T ', modelId: '' })).toEqual({
            ok: true,
            value: { code: 'M-PRESS-03', name: 'Press 200T', modelId: null },
        });
        expect(validateMachineInput({ code: 'M-PRESS-03', name: 'Press', modelId: '4' }).value.modelId).toBe(4);
        expect(validateMachineInput({ code: 'M-PRESS-03', name: 'Press', modelId: 7 }).value.modelId).toBe(7);
        expect(validateMachineInput({ code: 'M-PRESS-03', name: 'Press' }).value.modelId).toBeNull();
        expect(validateMachineInput({ code: 'M-PRESS-03', name: 'Press', modelId: null }).value.modelId).toBeNull();
    });

    it('reuses code/name rules', () => {
        expect(validateMachineInput({ code: 'M PRESS', name: 'x' }).ok).toBe(false);
        expect(validateMachineInput({ code: 'M-1', name: '' })).toEqual({ ok: false, message: 'กรุณากรอกชื่อ' });
    });

    it('a modelId that is not a positive integer is rejected', () => {
        for (const modelId of [0, -1, 1.5, 'x', true, {}]) expect(validateMachineInput({ code: 'M-1', name: 'x', modelId })).toEqual({ ok: false, message: 'รุ่นไม่ถูกต้อง' });
    });

    it('the old free-text field is ignored (B14a: models are a master now)', () => {
        expect(validateMachineInput({ code: 'M-1', name: 'x', model: 'Press 200T' }).value).toEqual({ code: 'M-1', name: 'x', modelId: null });
    });
});
