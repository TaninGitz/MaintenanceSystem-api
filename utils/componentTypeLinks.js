// Component type links of a code master (FailureCode B4c, SparePart B13a). Final link set =
// requested ids (each must be an active type, or one already linked) + links to soft-deleted types
// the form can't show — kept so a specialised code / part never silently turns general.
// Returns the sorted id list, or null when a requested id is not allowed.
async function resolveTypeLinks(client, requested, existingTypes = []) {
    const active = await client.componentType.findMany({ where: { id: { in: requested }, status: 'use' }, select: { id: true } });
    const ok = new Set([...active.map((t) => t.id), ...existingTypes.map((t) => t.id)]);
    if (requested.some((id) => !ok.has(id))) return null;
    const keptDeleted = existingTypes.filter((t) => t.status !== 'use').map((t) => t.id);
    return [...new Set([...requested, ...keptDeleted])].sort((a, b) => a - b);
}

// API shape of a row loaded with { componentTypes: { include: { componentType } } }:
// componentTypes [{ id, name, status }] (deleted ones included → "(ลบแล้ว)") + componentTypeIds.
function withTypes({ componentTypes, ...row }) {
    const types = componentTypes.map((l) => l.componentType).sort((a, b) => a.id - b.id);
    return { ...row, componentTypes: types, componentTypeIds: types.map((t) => t.id) };
}

const TYPES_INCLUDE = { componentTypes: { include: { componentType: { select: { id: true, name: true, status: true } } } } };

module.exports = { resolveTypeLinks, withTypes, TYPES_INCLUDE };
