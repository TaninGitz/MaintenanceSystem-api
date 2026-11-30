const { SETTING_DEFS, SETTING_GROUPS, defaultSettings, mergeSettings, validateSettings } = require('../settingDefs');

const D = defaultSettings();

describe('SETTING_DEFS (B12d)', () => {
    it('defaults equal the constants the system ran with before B12d', () => {
        expect(D).toEqual({
            IDLE_CARD_MIN: 5,
            IDLE_PASSWORD_HOURS: 8,
            ESCALATE_OPEN_MIN: 10,
            ESCALATE_SUP_MIN: 20,
            CONFIRM_REMIND_HOURS: 2,
            AUTO_CLOSE_WORK_HOURS: 12,
            STOPPED_AT_MAX_BACK_HOURS: 12,
            WORKLOG_AUTO_CUT_HOURS: 8,
            RESPONSE_TARGET_MIN: 10,
            REPEAT_FAILURE_MIN: 3,
        });
    });

    it('ranges are the ones the user agreed (2026-11-30)', () => {
        const range = Object.fromEntries(SETTING_DEFS.map((d) => [d.key, [d.min, d.max]]));
        expect(range).toEqual({
            IDLE_CARD_MIN: [1, 60],
            IDLE_PASSWORD_HOURS: [1, 24],
            ESCALATE_OPEN_MIN: [1, 120],
            ESCALATE_SUP_MIN: [1, 240],
            CONFIRM_REMIND_HOURS: [1, 24],
            AUTO_CLOSE_WORK_HOURS: [1, 168],
            STOPPED_AT_MAX_BACK_HOURS: [1, 72],
            WORKLOG_AUTO_CUT_HOURS: [1, 24],
            RESPONSE_TARGET_MIN: [1, 240],
            REPEAT_FAILURE_MIN: [2, 20],
        });
    });

    it('every def has a known group, a label and a unit; keys are unique; defaults are in range', () => {
        const groups = SETTING_GROUPS.map((g) => g.key);
        expect(new Set(SETTING_DEFS.map((d) => d.key)).size).toBe(SETTING_DEFS.length);
        for (const d of SETTING_DEFS) {
            expect(groups).toContain(d.group);
            expect(d.label).toBeTruthy();
            expect(d.unit).toBeTruthy();
            expect(d.default).toBeGreaterThanOrEqual(d.min);
            expect(d.default).toBeLessThanOrEqual(d.max);
        }
    });

    it('defaultSettings returns a fresh object each call', () => {
        const a = defaultSettings();
        a.IDLE_CARD_MIN = 99;
        expect(defaultSettings().IDLE_CARD_MIN).toBe(5);
    });
});

describe('mergeSettings (DB rows → values)', () => {
    it('no rows → defaults', () => {
        expect(mergeSettings([])).toEqual(D);
        expect(mergeSettings(undefined)).toEqual(D);
    });

    it('stored values override defaults', () => {
        const s = mergeSettings([{ key: 'IDLE_CARD_MIN', value: 15 }, { key: 'REPEAT_FAILURE_MIN', value: 5 }]);
        expect(s.IDLE_CARD_MIN).toBe(15);
        expect(s.REPEAT_FAILURE_MIN).toBe(5);
        expect(s.ESCALATE_OPEN_MIN).toBe(10);
    });

    it('ignores unknown keys and out-of-range / non-integer values (hand-edited DB) — falls back to default', () => {
        const s = mergeSettings([
            { key: 'NOPE', value: 1 },
            { key: 'IDLE_CARD_MIN', value: 0 },
            { key: 'IDLE_PASSWORD_HOURS', value: 25 },
            { key: 'CONFIRM_REMIND_HOURS', value: 1.5 },
            { key: 'RESPONSE_TARGET_MIN', value: null },
        ]);
        expect(s).toEqual(D);
        expect(s).not.toHaveProperty('NOPE');
    });

    it('a stored pair that breaks "Supervisor after leader" falls back to both defaults', () => {
        const s = mergeSettings([{ key: 'ESCALATE_OPEN_MIN', value: 30 }, { key: 'ESCALATE_SUP_MIN', value: 30 }]);
        expect(s.ESCALATE_OPEN_MIN).toBe(10);
        expect(s.ESCALATE_SUP_MIN).toBe(20);
    });
});

describe('validateSettings (admin input)', () => {
    it('accepts a partial change, returns the full values + only what changed', () => {
        const r = validateSettings({ IDLE_CARD_MIN: 10 }, D);
        expect(r.ok).toBe(true);
        expect(r.values).toEqual({ ...D, IDLE_CARD_MIN: 10 });
        expect(r.changed).toEqual({ IDLE_CARD_MIN: { from: 5, to: 10 } });
    });

    it('a value equal to the current one is not a change', () => {
        const r = validateSettings({ IDLE_CARD_MIN: 5, ESCALATE_OPEN_MIN: 10 }, D);
        expect(r.ok).toBe(true);
        expect(r.changed).toEqual({});
    });

    it('accepts integer strings (form input) and trims them', () => {
        const r = validateSettings({ IDLE_CARD_MIN: ' 7 ' }, D);
        expect(r.ok).toBe(true);
        expect(r.values.IDLE_CARD_MIN).toBe(7);
    });

    it('accepts the exact min and max', () => {
        expect(validateSettings({ AUTO_CLOSE_WORK_HOURS: 1 }, D).ok).toBe(true);
        expect(validateSettings({ AUTO_CLOSE_WORK_HOURS: 168 }, D).ok).toBe(true);
        expect(validateSettings({ REPEAT_FAILURE_MIN: 2 }, D).ok).toBe(true);
    });

    it('rejects out of range with a Thai message naming the range + unit', () => {
        const r = validateSettings({ AUTO_CLOSE_WORK_HOURS: 169, REPEAT_FAILURE_MIN: 1 }, D);
        expect(r.ok).toBe(false);
        expect(r.errors.AUTO_CLOSE_WORK_HOURS).toBe('ต้องอยู่ระหว่าง 1–168 ชม.');
        expect(r.errors.REPEAT_FAILURE_MIN).toBe('ต้องอยู่ระหว่าง 2–20 ครั้ง');
    });

    it('rejects non-integers, blanks, booleans, null', () => {
        for (const v of [1.5, '1.5', '', '  ', 'abc', true, null, '1e2', NaN, Infinity]) {
            const r = validateSettings({ IDLE_CARD_MIN: v }, D);
            expect(r.ok).toBe(false);
            expect(r.errors.IDLE_CARD_MIN).toBe('ต้องเป็นจำนวนเต็ม');
        }
    });

    it('rejects unknown keys', () => {
        const r = validateSettings({ HACK: 1 }, D);
        expect(r.ok).toBe(false);
        expect(r.errors.HACK).toBe('ไม่รู้จักค่านี้');
    });

    it('rejects a non-object body', () => {
        for (const v of [null, undefined, 5, 'x', []]) expect(validateSettings(v, D).ok).toBe(false);
    });

    it('Supervisor escalation must be later than leader escalation — checked on the resulting pair', () => {
        expect(validateSettings({ ESCALATE_SUP_MIN: 10 }, D).errors.ESCALATE_SUP_MIN).toBe('ต้องมากกว่าเวลาแจ้งหัวหน้าช่าง (10 นาที)');
        expect(validateSettings({ ESCALATE_OPEN_MIN: 25 }, D).errors.ESCALATE_SUP_MIN).toBe('ต้องมากกว่าเวลาแจ้งหัวหน้าช่าง (25 นาที)');
        expect(validateSettings({ ESCALATE_OPEN_MIN: 25, ESCALATE_SUP_MIN: 40 }, D).ok).toBe(true);
    });

    it('no cross-rule message when the leader value itself is invalid (one error is enough)', () => {
        const r = validateSettings({ ESCALATE_OPEN_MIN: 500 }, D);
        expect(r.errors.ESCALATE_OPEN_MIN).toBeTruthy();
        expect(r.errors.ESCALATE_SUP_MIN).toBeUndefined();
    });

    it('does not mutate current', () => {
        const cur = defaultSettings();
        validateSettings({ IDLE_CARD_MIN: 9 }, cur);
        expect(cur.IDLE_CARD_MIN).toBe(5);
    });
});
