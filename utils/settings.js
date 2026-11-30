// Read path for system settings (B12d). Every consumer does `const S = await settings.load()` and
// reads S.KEY (keys/defaults in utils/settingDefs). Cached in memory: the save in this process
// calls invalidate(), and the short TTL covers a second API instance. New values apply to open
// requests at once (user 2026-11-30) — the job picks them up on its next tick.
const prisma = require('./prismaClient');
const { mergeSettings } = require('./settingDefs');

const TTL_MS = 30 * 1000;
let cache = null; // { at, values }

async function load(client = prisma) {
    if (client === prisma && cache && Date.now() - cache.at < TTL_MS) return { ...cache.values };
    const values = mergeSettings(await client.systemSetting.findMany({ select: { key: true, value: true } }));
    if (client === prisma) cache = { at: Date.now(), values };
    return { ...values };
}

function invalidate() {
    cache = null;
}

module.exports = { load, invalidate };
