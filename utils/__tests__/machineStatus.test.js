const { DEACTIVATE_REASONS, validateDeactivateReason, currentDeactivation } = require('../machineStatus');

// B32 (user 2026-12-04): deactivating a machine needs a reason category (+ detail; required for OTHER).
describe('DEACTIVATE_REASONS', () => {
    it('has the agreed categories, OTHER last', () => {
        expect(Object.keys(DEACTIVATE_REASONS)).toEqual(['RETIRED', 'MAJOR_REPAIR', 'RELOCATED', 'IDLE', 'OTHER']);
    });
});

describe('validateDeactivateReason', () => {
    it('a category alone is enough', () => {
        expect(validateDeactivateReason({ reasonCode: 'RETIRED' })).toEqual({ ok: true, value: { reasonCode: 'RETIRED', reasonText: null } });
    });
    it('trims the detail; blank detail → null', () => {
        expect(validateDeactivateReason({ reasonCode: 'IDLE', reasonText: '  ไม่มีออเดอร์ Q1  ' }).value.reasonText).toBe('ไม่มีออเดอร์ Q1');
        expect(validateDeactivateReason({ reasonCode: 'IDLE', reasonText: '   ' }).value.reasonText).toBeNull();
    });
    it('no category → error', () => {
        expect(validateDeactivateReason({}).ok).toBe(false);
        expect(validateDeactivateReason({ reasonCode: '' }).ok).toBe(false);
        expect(validateDeactivateReason(undefined).ok).toBe(false);
    });
    it('unknown category → error', () => {
        expect(validateDeactivateReason({ reasonCode: 'SOLD' }).ok).toBe(false);
        expect(validateDeactivateReason({ reasonCode: 'toString' }).ok).toBe(false);
    });
    it('OTHER requires a detail', () => {
        const r = validateDeactivateReason({ reasonCode: 'OTHER', reasonText: '  ' });
        expect(r.ok).toBe(false);
        expect(r.message).toMatch(/รายละเอียด/);
        expect(validateDeactivateReason({ reasonCode: 'OTHER', reasonText: 'น้ำท่วม' }).ok).toBe(true);
    });
    it('detail is at most 200 characters', () => {
        expect(validateDeactivateReason({ reasonCode: 'IDLE', reasonText: 'ก'.repeat(200) }).ok).toBe(true);
        expect(validateDeactivateReason({ reasonCode: 'IDLE', reasonText: 'ก'.repeat(201) }).ok).toBe(false);
    });
    it('non-string detail → error', () => {
        expect(validateDeactivateReason({ reasonCode: 'IDLE', reasonText: 5 }).ok).toBe(false);
    });
});

describe('currentDeactivation — the log row that explains why a machine is off now', () => {
    const at = (s) => new Date(`2026-12-0${s}T08:00:00Z`);
    it('no logs (deactivated before B32) → null', () => {
        expect(currentDeactivation([])).toBeNull();
        expect(currentDeactivation(undefined)).toBeNull();
    });
    it('latest is a DEACTIVATE → that row', () => {
        const logs = [
            { id: 1, action: 'DEACTIVATE', createdAt: at(1) },
            { id: 2, action: 'ACTIVATE', createdAt: at(2) },
            { id: 3, action: 'DEACTIVATE', createdAt: at(3) },
        ];
        expect(currentDeactivation(logs).id).toBe(3);
    });
    it('order of the input does not matter', () => {
        const logs = [
            { id: 3, action: 'DEACTIVATE', createdAt: at(3) },
            { id: 1, action: 'DEACTIVATE', createdAt: at(1) },
        ];
        expect(currentDeactivation(logs).id).toBe(3);
    });
    it('latest is an ACTIVATE (machine back on) → null', () => {
        const logs = [
            { id: 1, action: 'DEACTIVATE', createdAt: at(1) },
            { id: 2, action: 'ACTIVATE', createdAt: at(2) },
        ];
        expect(currentDeactivation(logs)).toBeNull();
    });
    it('same timestamp → higher id wins', () => {
        const logs = [
            { id: 5, action: 'DEACTIVATE', createdAt: at(1) },
            { id: 4, action: 'ACTIVATE', createdAt: at(1) },
        ];
        expect(currentDeactivation(logs).id).toBe(5);
    });
});
