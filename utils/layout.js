// B34 (user 2026-12-04) ผังโรงงาน — one whole-factory layout stored as JSON in factory_layout.data:
// { items: [ {type:'MACHINE', machineId, x,y,w,h} | {type:'ZONE', label, color, x,y,w,h} | {type:'TEXT', label, x,y,w,h} ] }
// Positions/sizes are whole grid cells on a fixed 16:9 grid (the page scales it to the screen).
// Machines are never deleted, only deactivated: their spot is kept but hidden (visibleItems / keepHidden).
const GRID = { W: 96, H: 54 };
const MIN = { MACHINE: { w: 3, h: 2 }, ZONE: { w: 2, h: 2 }, TEXT: { w: 2, h: 1 } };
const ZONE_COLORS = ['blue', 'green', 'amber', 'red', 'gray']; // front maps them to theme tints
const LABEL_MAX = 50;
const ITEMS_MAX = 500;

const isInt = (v) => Number.isInteger(v);

function box(it) {
    const { x, y, w, h } = it;
    if (![x, y, w, h].every(isInt)) return null;
    const min = MIN[it.type];
    if (w < min.w || h < min.h || x < 0 || y < 0 || x + w > GRID.W || y + h > GRID.H) return null;
    return { x, y, w, h };
}

function label(raw, required) {
    if (raw != null && typeof raw !== 'string') return null;
    const t = (raw ?? '').trim();
    if (t.length > LABEL_MAX || (required && !t)) return null;
    return t;
}

// body { items } → { ok, value: { items } } (only known fields kept) | { ok: false, message }
function validateLayout(body, activeMachineIds) {
    const items = body?.items;
    if (!Array.isArray(items)) return { ok: false, message: 'ข้อมูลผังไม่ถูกต้อง' };
    if (items.length > ITEMS_MAX) return { ok: false, message: `ผังมีของได้ไม่เกิน ${ITEMS_MAX} ชิ้น` };
    const seen = new Set();
    const out = [];
    for (const it of items) {
        if (!it || !Object.hasOwn(MIN, it.type)) return { ok: false, message: 'ข้อมูลผังไม่ถูกต้อง' };
        const b = box(it);
        if (!b) return { ok: false, message: 'ตำแหน่งหรือขนาดอยู่นอกผัง' };
        if (it.type === 'MACHINE') {
            if (!activeMachineIds.has(it.machineId)) return { ok: false, message: 'ไม่พบเครื่องจักร หรือถูกปิดใช้งาน' };
            if (seen.has(it.machineId)) return { ok: false, message: 'วางเครื่องเดียวกันซ้ำ' };
            seen.add(it.machineId);
            out.push({ type: 'MACHINE', machineId: it.machineId, ...b });
        } else {
            const l = label(it.label, it.type === 'TEXT');
            if (l == null) return { ok: false, message: `ข้อความต้องมี 1–${LABEL_MAX} ตัวอักษร` };
            if (it.type === 'ZONE') {
                if (!ZONE_COLORS.includes(it.color)) return { ok: false, message: 'สีโซนไม่ถูกต้อง' };
                out.push({ type: 'ZONE', label: l, color: it.color, ...b });
            } else out.push({ type: 'TEXT', label: l, ...b });
        }
    }
    return { ok: true, value: { items: out } };
}

function parseLayout(json) {
    try {
        const items = JSON.parse(json ?? 'null')?.items;
        return Array.isArray(items) ? items : [];
    } catch {
        return [];
    }
}

const visibleItems = (items, activeIds) => items.filter((it) => it.type !== 'MACHINE' || activeIds.has(it.machineId));

// The page never sees inactive machines, so a save would drop their spots — add them back.
function keepHidden(stored, incoming, activeIds) {
    const placed = new Set(incoming.filter((it) => it.type === 'MACHINE').map((it) => it.machineId));
    const hidden = stored.filter((it) => it.type === 'MACHINE' && !activeIds.has(it.machineId) && !placed.has(it.machineId));
    return [...incoming, ...hidden];
}

// B34 ประวัติผัง: machines an old version refers to (some may be inactive by now)
const machineIdsOf = (items) => [...new Set(items.filter((it) => it.type === 'MACHINE').map((it) => it.machineId))];

// Restoring an old version: machines inactive now can't be placed. Their hidden spot = the one in
// the CURRENT layout if it has one, else the old version's — so reactivating brings them back.
const restoreItems = (oldItems, currentStored, activeIds) => keepHidden(oldItems, keepHidden(currentStored, visibleItems(oldItems, activeIds), activeIds), activeIds);

// B35 (user 2026-12-04) รูปช่างบนกล่องเครื่อง: everyone on the team (active assignments) of a
// machine's unfinished requests — DONE ones are left out like the board's "holding" (B29).
// working = their timer runs on THAT request. → { [machineId]: [{ id, name, role, working }] }
const CREW_STATUSES = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'REWORK'];
function machineCrew(requests, openLogs) {
    const running = new Set(openLogs.map((l) => `${l.userId}:${l.requestId}`));
    const byMachine = {};
    for (const r of requests) {
        if (!CREW_STATUSES.includes(r.status)) continue;
        for (const a of r.assignments) {
            const crew = (byMachine[r.machineId] ??= new Map());
            const prev = crew.get(a.userId);
            const working = running.has(`${a.userId}:${r.id}`);
            crew.set(a.userId, {
                id: a.userId,
                name: a.user.name,
                role: prev?.role === 'PRIMARY' || a.role === 'PRIMARY' ? 'PRIMARY' : 'HELPER',
                working: !!prev?.working || working,
            });
        }
    }
    const rank = (c) => (c.working ? 0 : 2) + (c.role === 'PRIMARY' ? 0 : 1);
    return Object.fromEntries(
        Object.entries(byMachine).map(([id, crew]) => [id, [...crew.values()].sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name, 'th'))]),
    );
}

module.exports = { GRID, MIN, ZONE_COLORS, LABEL_MAX, ITEMS_MAX, validateLayout, parseLayout, visibleItems, keepHidden, machineIdsOf, restoreItems, machineCrew };
