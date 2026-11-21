const prisma = require('../utils/prismaClient');

// In-app notifications (B10, spec §9). Always the caller's own rows. The front polls every 15 s:
//   GET  /api/notification/poll?after=<lastId>  → { unread, latestId, items }
//        no `after` = the latest 30 (bell list); with `after` = only newer ones (toasts)
//   POST /api/notification/read { ids: [..] } | { all: true }
const SELECT = { id: true, requestId: true, type: true, title: true, body: true, sound: true, readAt: true, createdAt: true };

module.exports = {
    poll: async (req, res) => {
        try {
            const userId = req.user.sub;
            const after = parseInt(req.query.after);
            const [unread, items] = await Promise.all([
                prisma.notification.count({ where: { userId, readAt: null } }),
                after >= 0
                    ? prisma.notification.findMany({ where: { userId, id: { gt: after } }, orderBy: { id: 'asc' }, take: 50, select: SELECT })
                    : prisma.notification.findMany({ where: { userId }, orderBy: { id: 'desc' }, take: 30, select: SELECT }),
            ]);
            const latest = await prisma.notification.findFirst({ where: { userId }, orderBy: { id: 'desc' }, select: { id: true } });
            return res.send({ unread, latestId: latest?.id ?? 0, items });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    read: async (req, res) => {
        try {
            const userId = req.user.sub;
            const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
            if (!ids.length && req.body?.all !== true) return res.status(400).send({ message: 'ไม่ได้ระบุรายการ' });
            const where = { userId, readAt: null, ...(req.body?.all === true ? {} : { id: { in: ids } }) };
            const { count } = await prisma.notification.updateMany({ where, data: { readAt: new Date() } });
            return res.send({ message: 'success', count });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
