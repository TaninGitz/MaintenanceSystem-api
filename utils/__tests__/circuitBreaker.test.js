const { createCircuitBreaker } = require('../circuitBreaker');

describe('createCircuitBreaker', () => {
    const COOLDOWN = 1000;

    it('allows calls before any failure', () => {
        const cb = createCircuitBreaker(COOLDOWN);
        expect(cb.canTry(0)).toBe(true);
    });

    it('blocks calls during the cooldown window after a failure', () => {
        const cb = createCircuitBreaker(COOLDOWN);
        cb.recordFailure(0);
        expect(cb.canTry(500)).toBe(false); // still cooling down
        expect(cb.canTry(999)).toBe(false);
    });

    it('allows calls again exactly when the cooldown elapses', () => {
        const cb = createCircuitBreaker(COOLDOWN);
        cb.recordFailure(0);
        expect(cb.canTry(1000)).toBe(true); // boundary is inclusive
        expect(cb.canTry(1500)).toBe(true);
    });

    it('resets immediately on success', () => {
        const cb = createCircuitBreaker(COOLDOWN);
        cb.recordFailure(0);
        cb.recordSuccess();
        expect(cb.canTry(1)).toBe(true);
    });
});
