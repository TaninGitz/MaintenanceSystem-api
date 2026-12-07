const { GRID, ZONE_COLORS, validateLayout, parseLayout, visibleItems, keepHidden, machineIdsOf, restoreItems } = require('../layout');

// B34 (user 2026-12-04): one whole-factory layout, positions in grid cells (96×54).
const m = (machineId, x = 0, y = 0, w = 4, h = 3) => ({ type: 'MACHINE', machineId, x, y, w, h });
const zone = (over = {}) => ({ type: 'ZONE', label: 'โซน A', color: 'blue', x: 0, y: 0, w: 10, h: 10, ...over });
const text = (over = {}) => ({ type: 'TEXT', label: 'ทางออก', x: 5, y: 5, w: 6, h: 2, ...over });
const ACTIVE = new Set([1, 2, 3]);

describe('GRID / ZONE_COLORS', () => {
    it('16:9 grid of 96×54 cells', () => {
        expect(GRID).toEqual({ W: 96, H: 54 });
    });
    it('five zone colours', () => {
        expect(ZONE_COLORS).toHaveLength(5);
    });
});

describe('validateLayout', () => {
    it('accepts machines, zones and texts; keeps only known fields', () => {
        const r = validateLayout({ items: [m(1), zone({ junk: 1 }), text()] }, ACTIVE);
        expect(r.ok).toBe(true);
        expect(r.value.items[1]).toEqual({ type: 'ZONE', label: 'โซน A', color: 'blue', x: 0, y: 0, w: 10, h: 10 });
        expect(r.value.items[0]).toEqual({ type: 'MACHINE', machineId: 1, x: 0, y: 0, w: 4, h: 3 });
    });
    it('empty layout is fine', () => {
        expect(validateLayout({ items: [] }, ACTIVE)).toEqual({ ok: true, value: { items: [] } });
    });
    it('items must be an array', () => {
        expect(validateLayout({}, ACTIVE).ok).toBe(false);
        expect(validateLayout(undefined, ACTIVE).ok).toBe(false);
    });
    it('unknown type → error', () => {
        expect(validateLayout({ items: [{ type: 'CIRCLE', x: 0, y: 0, w: 4, h: 4 }] }, ACTIVE).ok).toBe(false);
    });
    it('coordinates must be integers inside the grid', () => {
        expect(validateLayout({ items: [m(1, -1)] }, ACTIVE).ok).toBe(false);
        expect(validateLayout({ items: [m(1, 1.5)] }, ACTIVE).ok).toBe(false);
        expect(validateLayout({ items: [m(1, 92, 0, 4, 3)] }, ACTIVE).ok).toBe(true); // touches the right edge
        expect(validateLayout({ items: [m(1, 93, 0, 4, 3)] }, ACTIVE).ok).toBe(false);
        expect(validateLayout({ items: [m(1, 0, 52, 4, 3)] }, ACTIVE).ok).toBe(false);
        expect(validateLayout({ items: [m(1, '0')] }, ACTIVE).ok).toBe(false);
    });
    it('minimum sizes: machine 3×2, zone 2×2, text 2×1', () => {
        expect(validateLayout({ items: [m(1, 0, 0, 3, 2)] }, ACTIVE).ok).toBe(true);
        expect(validateLayout({ items: [m(1, 0, 0, 2, 2)] }, ACTIVE).ok).toBe(false);
        expect(validateLayout({ items: [zone({ w: 2, h: 1 })] }, ACTIVE).ok).toBe(false);
        expect(validateLayout({ items: [text({ w: 2, h: 1 })] }, ACTIVE).ok).toBe(true);
    });
    it('machine must be active, and placed once', () => {
        expect(validateLayout({ items: [m(9)] }, ACTIVE).ok).toBe(false);
        expect(validateLayout({ items: [m(1), m(1, 10)] }, ACTIVE).ok).toBe(false);
    });
    it('zone colour must be one of ZONE_COLORS', () => {
        expect(validateLayout({ items: [zone({ color: 'pink' })] }, ACTIVE).ok).toBe(false);
    });
    it('labels: trimmed, required for text, ≤ 50 characters', () => {
        expect(validateLayout({ items: [text({ label: '  ทางออก  ' })] }, ACTIVE).value.items[0].label).toBe('ทางออก');
        expect(validateLayout({ items: [text({ label: '   ' })] }, ACTIVE).ok).toBe(false);
        expect(validateLayout({ items: [zone({ label: '' })] }, ACTIVE).value.items[0].label).toBe(''); // unnamed zone ok
        expect(validateLayout({ items: [zone({ label: 'ก'.repeat(51) })] }, ACTIVE).ok).toBe(false);
        expect(validateLayout({ items: [text({ label: 5 })] }, ACTIVE).ok).toBe(false);
    });
    it('at most 500 items', () => {
        const many = Array.from({ length: 501 }, () => text());
        expect(validateLayout({ items: many }, ACTIVE).ok).toBe(false);
    });
});

describe('parseLayout — the stored JSON', () => {
    it('reads items', () => {
        expect(parseLayout(JSON.stringify({ items: [m(1)] }))).toEqual([m(1)]);
    });
    it('null / broken / wrong shape → []', () => {
        expect(parseLayout(null)).toEqual([]);
        expect(parseLayout('{oops')).toEqual([]);
        expect(parseLayout('{"items":5}')).toEqual([]);
    });
});

describe('visibleItems — what the page gets', () => {
    it('drops machines that are no longer active, keeps zones/texts', () => {
        expect(visibleItems([m(1), m(9), zone()], ACTIVE)).toEqual([m(1), zone()]);
    });
});

describe('keepHidden — saving must not lose deactivated machines’ spots', () => {
    it('adds back stored items of inactive machines', () => {
        expect(keepHidden([m(1), m(9, 50, 50), zone()], [m(2)], ACTIVE)).toEqual([m(2), m(9, 50, 50)]);
    });
    it('nothing hidden → the new items as they are', () => {
        expect(keepHidden([m(1)], [m(3)], ACTIVE)).toEqual([m(3)]);
    });
});

// B34 ประวัติผัง (user 2026-12-04): view an old version, restore = save it again as a new version
describe('machineIdsOf — machines a (possibly old) layout refers to', () => {
    it('unique ids of MACHINE items only', () => {
        expect(machineIdsOf([m(1), zone(), m(9), text(), m(1)])).toEqual([1, 9]);
    });
    it('empty → []', () => {
        expect(machineIdsOf([])).toEqual([]);
    });
});

describe('restoreItems — an old version brought back', () => {
    it('machines inactive now are not shown but keep the old version’s spot (hidden)', () => {
        expect(restoreItems([m(1), m(9, 40, 20), zone()], [], ACTIVE)).toEqual([m(1), zone(), m(9, 40, 20)]);
    });
    it('keeps the CURRENT hidden spots of inactive machines (not the old ones)', () => {
        const old = [m(1), m(9, 0, 0)];
        const current = [m(2), m(9, 50, 30)];
        expect(restoreItems(old, current, ACTIVE)).toEqual([m(1), m(9, 50, 30)]);
    });
});

// B35 (user 2026-12-04): technicians on a machine box — everyone on the team of its unfinished
// requests, working (a timer running on that request) vs holding (like the board's B29 dots)
describe('machineCrew', () => {
    const { machineCrew } = require('../layout');
    const a = (userId, name, role = 'PRIMARY') => ({ userId, role, user: { name } });
    const req = (id, machineId, status, assignments) => ({ id, machineId, status, assignments });

    it('team per machine; working = open log on that request', () => {
        const crew = machineCrew([req(10, 1, 'IN_PROGRESS', [a(5, 'สมชาย'), a(6, 'สมหญิง', 'HELPER')])], [{ userId: 5, requestId: 10 }]);
        expect(crew).toEqual({
            1: [
                { id: 5, name: 'สมชาย', role: 'PRIMARY', working: true },
                { id: 6, name: 'สมหญิง', role: 'HELPER', working: false },
            ],
        });
    });
    it('a timer on ANOTHER request does not count here', () => {
        expect(machineCrew([req(10, 1, 'ASSIGNED', [a(5, 'ก')])], [{ userId: 5, requestId: 99 }])[1][0].working).toBe(false);
    });
    it('DONE (waiting for confirm) and finished requests are left out', () => {
        expect(machineCrew([req(10, 1, 'DONE', [a(5, 'ก')]), req(11, 2, 'CLOSED', [a(6, 'ข')])], [])).toEqual({});
    });
    it('same person on two requests of one machine → once; working / PRIMARY win', () => {
        const crew = machineCrew(
            [req(10, 1, 'ON_HOLD', [a(5, 'ก', 'HELPER')]), req(11, 1, 'IN_PROGRESS', [a(5, 'ก', 'PRIMARY')])],
            [{ userId: 5, requestId: 11 }],
        );
        expect(crew[1]).toEqual([{ id: 5, name: 'ก', role: 'PRIMARY', working: true }]);
    });
    it('order: working first, then primary, then name', () => {
        const crew = machineCrew([req(10, 1, 'IN_PROGRESS', [a(1, 'ค', 'HELPER'), a(2, 'ข', 'HELPER'), a(3, 'ก', 'PRIMARY'), a(4, 'ง', 'HELPER')])], [{ userId: 4, requestId: 10 }]);
        expect(crew[1].map((c) => c.id)).toEqual([4, 3, 2, 1]);
    });
    it('no assignments → machine not listed', () => {
        expect(machineCrew([req(10, 1, 'OPEN', [])], [])).toEqual({});
    });
});
