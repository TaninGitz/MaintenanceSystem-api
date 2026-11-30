const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { SETTING_GROUPS, SETTING_DEFS, mergeSettings, validateSettings } = require('../utils/settingDefs');
const settings = require('../utils/settings');

// ค่าระบบ (B12d). Routes: setting.manage (ADMIN), plus a read-only /public subset any signed-in
// user needs on screen. Rules + ranges: utils/settingDefs. A save sends only the keys it changes;
// it is validated against the values read under a table lock (UPDLOCK, HOLDLOCK) so two admins
// saving at once can't break a cross-field rule (Supervisor after leader) between them. Same key
// saved twice = last write wins (both are in the audit log). New values apply at once (cache
// invalidated; jobs read them on the next tick).
class HttpError extends Error {
    constructor(status, message, extra) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}
function fail(res, e) {
    if (e instanceof HttpError) return res.status(e.status).send({ message: e.message, ...e.extra });
    return res.status(500).send({ message: e.message });
}

function view(values) {
    return {
        groups: SETTING_GROUPS,
        results: SETTING_DEFS.map((d) => ({ key: d.key, group: d.group, label: d.label, unit: d.unit, min: d.min, max: d.max, default: d.default, value: values[d.key] })),
    };
}

module.exports = {
    // GET /api/setting — every setting with its range, default and current value
    list: async (req, res) => {
        try {
            return res.send(view(await settings.load()));
        } catch (e) {
            return fail(res, e);
        }
    },

    // PUT /api/setting { KEY: value, ... } — only the keys being changed
    save: async (req, res) => {
        try {
            const actorId = req.user.sub;
            const values = await prisma.$transaction(async (tx) => {
                const rows = await tx.$queryRaw`SELECT [key], [value] FROM [dbo].[system_settings] WITH (UPDLOCK, HOLDLOCK)`;
                const current = mergeSettings(rows);
                const v = validateSettings(req.body, current);
                if (!v.ok) throw new HttpError(400, 'ค่าไม่ถูกต้อง', { error: 'INVALID_SETTING', errors: v.errors });
                const keys = Object.keys(v.changed);
                for (const key of keys) {
                    const value = v.values[key];
                    await tx.systemSetting.upsert({ where: { key }, create: { key, value, updatedById: actorId }, update: { value, updatedById: actorId } });
                }
                if (keys.length) await logAudit(tx, { entityType: 'SystemSetting', entityId: 0, action: 'update', actorId, changes: v.changed });
                return v.values;
            });
            settings.invalidate();
            return res.send({ message: 'success', ...view(values) });
        } catch (e) {
            return fail(res, e);
        }
    },

    // GET /api/setting/public — what screens show to everyone (form hint "ย้อนได้ไม่เกิน N ชม.")
    publicValues: async (req, res) => {
        try {
            const S = await settings.load();
            return res.send({ STOPPED_AT_MAX_BACK_HOURS: S.STOPPED_AT_MAX_BACK_HOURS });
        } catch (e) {
            return fail(res, e);
        }
    },
};
