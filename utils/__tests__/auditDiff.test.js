const { diffFields } = require('../auditDiff');

describe('diffFields', () => {
    it('returns an empty object when nothing changed', () => {
        expect(diffFields({ name: 'A', points: 1 }, { name: 'A', points: 1 })).toEqual({});
    });

    it('reports a single changed field', () => {
        expect(diffFields({ name: 'A' }, { name: 'B' })).toEqual({ name: { from: 'A', to: 'B' } });
    });

    it('reports multiple changed fields but omits fields that stayed the same', () => {
        expect(diffFields({ name: 'A', points: 1, text: 'same' }, { name: 'B', points: 2, text: 'same' })).toEqual({
            name: { from: 'A', to: 'B' },
            points: { from: 1, to: 2 },
        });
    });

    it('excludes fields listed in ignoreFields even when their value differs', () => {
        const before = { name: 'A', updatedAt: new Date('2026-01-01') };
        const after = { name: 'A', updatedAt: new Date('2026-02-01') };
        expect(diffFields(before, after, ['updatedAt'])).toEqual({});
    });

    it('does not report a Date field as changed when it represents the same instant as a different object instance', () => {
        const before = { updatedAt: new Date('2026-07-16T10:00:00.000Z') };
        const after = { updatedAt: new Date('2026-07-16T10:00:00.000Z') };
        expect(before.updatedAt).not.toBe(after.updatedAt);
        expect(diffFields(before, after)).toEqual({});
    });

    it('normalizes null <-> value transitions to null (not undefined) on both sides', () => {
        expect(diffFields({ note: null }, { note: '/foo.pdf' })).toEqual({
            note: { from: null, to: '/foo.pdf' },
        });
        expect(diffFields({ note: '/foo.pdf' }, { note: null })).toEqual({
            note: { from: '/foo.pdf', to: null },
        });
    });

    it('returns an empty object instead of throwing when before or after is null/undefined', () => {
        expect(diffFields(null, { name: 'A' })).toEqual({});
        expect(diffFields({ name: 'A' }, null)).toEqual({});
        expect(diffFields(undefined, undefined)).toEqual({});
    });
});
