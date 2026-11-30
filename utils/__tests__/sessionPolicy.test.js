const { LOGIN_METHODS, idleTimeoutMs, normalizeLoginMethod } = require('../sessionPolicy');
const { defaultSettings } = require('../settingDefs');

const S = defaultSettings();


describe('idleTimeoutMs (spec §4.2)', () => {
    it('card session idles out after 5 minutes', () => {
        expect(idleTimeoutMs('card', S)).toBe(5 * 60 * 1000);
    });

    it('password session idles out after 8 hours', () => {
        expect(idleTimeoutMs('password', S)).toBe(8 * 60 * 60 * 1000);
    });

    it('throws on an unknown method rather than silently picking a timeout', () => {
        expect(() => idleTimeoutMs('sso', S)).toThrow();
        expect(() => idleTimeoutMs(undefined, S)).toThrow();
    });

    it('uses the system settings (B12d): card in minutes, password in hours', () => {
        const custom = { ...S, IDLE_CARD_MIN: 15, IDLE_PASSWORD_HOURS: 2 };
        expect(idleTimeoutMs('card', custom)).toBe(15 * 60 * 1000);
        expect(idleTimeoutMs('password', custom)).toBe(2 * 60 * 60 * 1000);
    });

    it('throws without settings rather than silently using a constant', () => {
        expect(() => idleTimeoutMs('card')).toThrow();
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
