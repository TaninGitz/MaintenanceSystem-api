const { LOGIN_METHODS, idleTimeoutMs, refreshExpiresAt, normalizeLoginMethod } = require('../sessionPolicy');

const NOW = new Date('2026-11-03T01:00:00.000Z');

describe('idleTimeoutMs (spec §4.2)', () => {
    it('card session idles out after 5 minutes', () => {
        expect(idleTimeoutMs('card')).toBe(5 * 60 * 1000);
    });

    it('password session idles out after 8 hours', () => {
        expect(idleTimeoutMs('password')).toBe(8 * 60 * 60 * 1000);
    });

    it('throws on an unknown method rather than silently picking a timeout', () => {
        expect(() => idleTimeoutMs('sso')).toThrow();
        expect(() => idleTimeoutMs(undefined)).toThrow();
    });
});

describe('refreshExpiresAt', () => {
    it('slides the refresh token to now + idle timeout of the method', () => {
        expect(refreshExpiresAt('card', NOW).toISOString()).toBe('2026-11-03T01:05:00.000Z');
        expect(refreshExpiresAt('password', NOW).toISOString()).toBe('2026-11-03T09:00:00.000Z');
    });

    it('does not mutate the given date', () => {
        const now = new Date(NOW);
        refreshExpiresAt('card', now);
        expect(now.toISOString()).toBe(NOW.toISOString());
    });
});

describe('normalizeLoginMethod', () => {
    it('keeps known methods', () => {
        for (const m of LOGIN_METHODS) expect(normalizeLoginMethod(m)).toBe(m);
    });

    it('falls back to password for missing/unknown (tokens issued before B2c have no claim)', () => {
        expect(normalizeLoginMethod(undefined)).toBe('password');
        expect(normalizeLoginMethod(null)).toBe('password');
        expect(normalizeLoginMethod('CARD')).toBe('password');
    });
});
