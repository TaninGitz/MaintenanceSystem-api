// Model template Export / Import (B40). Pure. Decisions (user 2026-12-09):
// * the file is the truth PER MODEL: for a model in the file, its nodes are added / retyped /
//   reactivated, and every active node not in the file is deactivated (never deleted) · models not in
//   the file are not touched · a template node has no code, so it is known by model + path of names
//   (case and repeated spaces ignored) — renaming in Excel = old node off + new node on
// * 3 level columns (MAX_DEPTH = 3, utils/componentTree) — no "A > B" separator to escape
// * a parent without a row of its own is created for it (no type), or reactivated if it is off
// * an unknown model name becomes a new model (as B39); an unknown type name a new type (as B38);
//   blank type = none · "X (ลบแล้ว)" from an export keeps the node's current deleted type
// * one bad row skips its whole model — otherwise the node on that row would be deactivated as
//   "not in the file" · the API also skips a model whose template changed while it imported
// * export = active nodes under an active ancestry, so export → import = every row the same
const { nameKey } = require('./machineImport');
const { typeKey } = require('./failureCodeImport');

const TEMPLATE_IMPORT_MAX = 2000;
const NAME_MAX = 100; // ComponentTemplate.name NVarChar(100)
const MODEL_NAME_MAX = 100; // MachineModel.name NVarChar(100)
const TYPE_NAME_MAX = 50; // ComponentType.name NVarChar(50)
const DELETED = '(ลบแล้ว)';

const TEMPLATE_COLUMNS = [
    { header: 'รุ่น', key: 'model', width: 24 },
    { header: 'ชั้น 1', key: 'l1', width: 24 },
    { header: 'ชั้น 2', key: 'l2', width: 24 },
    { header: 'ชั้น 3', key: 'l3', width: 24 },
    { header: 'ประเภท Component', key: 'type', width: 24 },
];

const text = (v) => (v == null ? '' : String(v).trim().replace(/\s+/g, ' '));
const pathKey = (path) => path.map(nameKey).join('\u0000');
const byText = (a, b) => a.localeCompare(b, 'th');
function byPath(a, b) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
        const c = byText(a[i], b[i]);
        if (c) return c;
    }
    return a.length - b.length;
}
const typeLabel = (n) => (n.typeName ? n.typeName + (n.typeStatus === 'use' ? '' : ` ${DELETED}`) : '');
const deletedTypeMessage = (name) => `ประเภท "${name}" ถูกลบไปแล้ว — แก้ชื่อในไฟล์ หรือใช้ประเภทอื่น`;

// Every node of one model with its path of names (inactive ones too).
function withPaths(nodes) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const pathOf = (n) => {
        const out = [];
        for (let cur = n; cur; cur = byId.get(cur.parentId)) out.unshift(cur.name);
        return out;
    };
    return nodes.map((n) => ({ node: n, path: pathOf(n) }));
}

// The template of one existing model, keyed by path: an active node wins over an inactive one.
// dup = the name of two ACTIVE siblings that share a name (the model can't be imported until fixed).
function templateIndex(nodes) {
    const map = new Map();
    let dup = null;
    const all = withPaths(nodes);
    for (const e of all.filter((x) => x.node.status !== 'use')) if (!map.has(pathKey(e.path))) map.set(pathKey(e.path), e);
    const active = new Map();
    for (const e of all.filter((x) => x.node.status === 'use')) {
        const k = pathKey(e.path);
        if (active.has(k)) {
            dup ??= active.get(k).node.name;
            continue;
        }
        active.set(k, e);
        map.set(k, e);
    }
    return { map, dup };
}

// Rows for the export sheet: active nodes under an active ancestry, by model then path.
function templateExportRows(models, nodes) {
    const out = [];
    for (const m of [...models].sort((a, b) => byText(a.name, b.name))) {
        const mine = nodes.filter((n) => n.modelId === m.id);
        const byId = new Map(mine.map((n) => [n.id, n]));
        const live = (n) => {
            for (let cur = n; cur; cur = byId.get(cur.parentId)) if (cur.status !== 'use') return false;
            return true;
        };
        const rows = withPaths(mine.filter(live)).sort((a, b) => byPath(a.path, b.path));
        for (const { node, path } of rows) out.push({ model: m.name, l1: path[0] ?? '', l2: path[1] ?? '', l3: path[2] ?? '', type: typeLabel(node) });
    }
    return out;
}

// input = [{ row, model, l1, l2, l3, type }] (raw cells)
// models = Map<nameKey, { id, name, status }> · types = Map<typeKey, { id, name, status }> (active wins)
// nodes = every template node [{ id, modelId, parentId, name, status, componentTypeId, typeName, typeStatus, updatedAt }]
// Returns the file rows (in order), then extra rows (row: null) — parents created / reactivated for a
// child, and nodes deactivated because the file left them out. Statuses: new / update / same / error.
function parseTemplateRows(input, { models, nodes, types }) {
    const indexes = new Map(); // model id → templateIndex
    const indexOf = (modelId) => {
        if (!indexes.has(modelId)) indexes.set(modelId, templateIndex(nodes.filter((n) => n.modelId === modelId)));
        return indexes.get(modelId);
    };
    const newModels = new Map();
    const newTypes = new Map();
    const seen = new Map(); // modelKey + pathKey → row

    const rows = input.map((r) => {
        const out = { row: r.row, modelName: text(r.model), path: [text(r.l1), text(r.l2), text(r.l3)].filter(Boolean), typeName: text(r.type), modelId: null, newModel: null, typeId: null, newType: null, id: null, status: 'error', changes: null, message: '' };
        const error = (message) => ({ ...out, message });

        if (!out.modelName) return error('กรุณากรอกรุ่น');
        const model = models.get(nameKey(out.modelName)) ?? null;
        if (model && model.status !== 'use') return { ...error(`รุ่น "${model.name}" ปิดใช้งานอยู่`), modelName: model.name };
        if (!model && out.modelName.length > MODEL_NAME_MAX) return error(`ชื่อรุ่นต้องไม่เกิน ${MODEL_NAME_MAX} ตัวอักษร`);
        const modelName = model?.name ?? newModels.get(nameKey(out.modelName)) ?? out.modelName;
        const withModel = { ...out, modelName, modelId: model?.id ?? null, newModel: model ? null : modelName };
        const fail = (message) => ({ ...withModel, message });

        const l = [text(r.l1), text(r.l2), text(r.l3)];
        if (!l[0]) return fail('กรุณากรอกชั้น 1');
        if (l[2] && !l[1]) return fail('กรุณากรอกชั้น 2 ก่อนชั้น 3');
        if (out.path.some((n) => n.length > NAME_MAX)) return fail(`ชื่อต้องไม่เกิน ${NAME_MAX} ตัวอักษร`);

        const key = nameKey(modelName) + '\u0001' + pathKey(out.path);
        if (seen.has(key)) return fail(`ซ้ำกับแถว ${seen.get(key)}`);
        const cur = model ? indexOf(model.id).map.get(pathKey(out.path))?.node : null;

        let typeId = null;
        let typeName = '';
        let newType = null;
        if (out.typeName.endsWith(DELETED)) {
            const base = text(out.typeName.slice(0, -DELETED.length));
            const keep = cur && cur.typeName && cur.typeStatus !== 'use' && typeKey(cur.typeName) === typeKey(base);
            if (!keep) return fail(deletedTypeMessage(types.get(typeKey(base))?.name ?? base));
            typeId = cur.componentTypeId;
            typeName = cur.typeName;
        } else if (out.typeName) {
            const t = types.get(typeKey(out.typeName));
            if (t && t.status !== 'use') return fail(deletedTypeMessage(t.name));
            if (t) {
                typeId = t.id;
                typeName = t.name;
            } else {
                if (out.typeName.length > TYPE_NAME_MAX) return fail(`ชื่อประเภท Component ต้องไม่เกิน ${TYPE_NAME_MAX} ตัวอักษร`);
                newType = newTypes.get(typeKey(out.typeName)) ?? out.typeName;
                typeName = newType;
            }
        }

        seen.set(key, r.row);
        if (!model && !newModels.has(nameKey(modelName))) newModels.set(nameKey(modelName), modelName);
        if (newType && !newTypes.has(typeKey(newType))) newTypes.set(typeKey(newType), newType);
        return { ...withModel, typeId, typeName, newType, status: 'ok', cur };
    });

    // Per model: one bad row (or a template with duplicate names) skips it; otherwise compare.
    const groups = new Map();
    for (const r of rows) {
        if (!r.modelName) continue;
        const k = nameKey(r.modelName);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(r);
    }
    const extras = [];
    for (const group of groups.values()) {
        const firstBad = group.find((r) => r.status === 'error');
        const modelId = group[0].modelId;
        const dup = modelId ? indexOf(modelId).dup : null;
        if (firstBad || dup) {
            const message = dup ? `แม่แบบของรุ่นนี้มีชื่อซ้ำ "${dup}" — แก้ในหน้าจอก่อน` : `รุ่นนี้มีแถวผิด (แถว ${firstBad.row}) — ไม่ได้นำเข้ารุ่นนี้`;
            for (const r of group) if (r.status !== 'error' || dup) Object.assign(r, { status: 'error', message });
            continue;
        }
        const index = modelId ? indexOf(modelId).map : new Map();
        const base = { modelName: group[0].modelName, modelId, newModel: group[0].newModel };

        // Wanted paths: each row, and each of its parents (the row's own spelling).
        const wanted = new Map();
        for (const r of group) {
            for (let i = 1; i < r.path.length; i++) {
                const p = r.path.slice(0, i);
                if (!wanted.has(pathKey(p))) wanted.set(pathKey(p), { path: p, row: null });
            }
            wanted.set(pathKey(r.path), { path: r.path, row: r });
        }

        for (const w of [...wanted.values()].sort((a, b) => byPath(a.path, b.path))) {
            const cur = index.get(pathKey(w.path))?.node ?? null;
            if (!w.row) {
                if (!cur) extras.push({ row: null, ...base, path: w.path, typeName: '', typeId: null, newType: null, id: null, status: 'new', changes: null, message: 'จุดแม่ — สร้างให้ (ไม่มีประเภท)' });
                else if (cur.status !== 'use') extras.push({ row: null, ...base, path: w.path, typeName: cur.typeName ?? '', typeId: cur.componentTypeId, newType: null, id: cur.id, status: 'update', changes: { status: { from: 'inactive', to: 'use' } }, message: 'จุดแม่ — เปิดใช้งานกลับ' });
                continue;
            }
            const r = w.row;
            if (!cur) {
                Object.assign(r, { status: 'new' });
                continue;
            }
            const changes = {};
            const name = r.path[r.path.length - 1];
            if (cur.name !== name) changes.name = { from: cur.name, to: name };
            if (r.newType || cur.componentTypeId !== r.typeId) changes.type = { from: cur.typeName ?? '', to: r.typeName };
            if (cur.status !== 'use') changes.status = { from: 'inactive', to: 'use' };
            const changed = Object.keys(changes).length > 0;
            Object.assign(r, { id: cur.id, status: changed ? 'update' : 'same', changes: changed ? changes : null, message: changed ? '' : 'ไม่มีการเปลี่ยนแปลง' });
        }

        // Active nodes the file left out → off.
        const off = [];
        for (const [k, e] of index) if (e.node.status === 'use' && !wanted.has(k)) off.push(e);
        for (const e of off.sort((a, b) => byPath(a.path, b.path))) {
            extras.push({ row: null, ...base, path: e.path, typeName: typeLabel(e.node), typeId: e.node.componentTypeId, newType: null, id: e.node.id, status: 'update', changes: { status: { from: 'use', to: 'inactive' } }, message: 'ไม่มีในไฟล์ — ปิดใช้งาน' });
        }
    }
    return [...rows.map(({ cur, ...r }) => r), ...extras];
}

function templateImportSummary(rows) {
    const out = { total: rows.length, new: 0, update: 0, same: 0, error: 0, deactivate: 0, newModels: [], newTypes: [] };
    const models = new Set();
    const types = new Set();
    for (const r of rows) {
        out[r.status]++;
        if (r.status !== 'new' && r.status !== 'update') continue;
        if (r.changes?.status?.to === 'inactive') out.deactivate++;
        if (r.newModel && !models.has(nameKey(r.newModel))) {
            models.add(nameKey(r.newModel));
            out.newModels.push(r.newModel);
        }
        if (r.newType && !types.has(typeKey(r.newType))) {
            types.add(typeKey(r.newType));
            out.newTypes.push(r.newType);
        }
    }
    return out;
}

// A model's template as it stood when read: the API compares it again inside the write transaction.
function templateStamp(nodes) {
    return [...nodes]
        .sort((a, b) => a.id - b.id)
        .map((n) => `${n.id}:${new Date(n.updatedAt).toISOString()}`)
        .join(',');
}

module.exports = { TEMPLATE_IMPORT_MAX, TEMPLATE_COLUMNS, pathKey, templateIndex, parseTemplateRows, templateImportSummary, templateExportRows, templateStamp };
