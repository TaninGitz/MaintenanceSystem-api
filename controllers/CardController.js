const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { normalizeCardNo } = require('../utils/cardNo');
const { cardBindError, loginLogWhere } = require('../utils/cardAdmin');

// บัตรพนักงาน + ประวัติ login (B12b, spec §4.2). Routes: user.manage (ADMIN). Rules: utils/cardAdmin.
// A card number is active for one person at a time — the filtered unique index
// employee_cards(cardNo) WHERE status='active' is the race safety net (P2002 → 409).
// Always look cards up with findFirst + status (filtered unique — never findUnique on cardNo).
const PAGE = 50;
const RACE = 'บัตรนี้เพิ่งถูกผูกกับผู้อื่น กรุณาโหลดใหม่';

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
function fail(res, e) {
    if (e instanceof HttpError) return res.status(e.status).send({ message: e.message });
    if (e?.code === 'P2002') return res.status(409).send({ message: RACE });
    return res.status(500).send({ message: e.message });
}
const posInt = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);
const CARD_SELECT = { id: true, cardNo: true, status: true, issuedAt: true, revokedAt: true };

async function activeHolder(client, cardNo) {
    const c = await client.employeeCard.findFirst({ where: { cardNo, status: 'active' }, select: { userId: true, user: { select: { employeeCode: true, name: true } } } });
    return c ? { userId: c.userId, employeeCode: c.user.employeeCode, name: c.user.name } : null;
}

module.exports = {
    // GET /api/user/:id/cards — active first, newest first
    list: async (req, res) => {
        try {
            const userId = posInt(req.params.id);
            const user = userId && (await prisma.user.findUnique({ where: { id: userId }, select: { id: true, employeeCode: true, name: true, status: true } }));
            if (!user) throw new HttpError(404, 'ไม่พบผู้ใช้');
            const cards = await prisma.employeeCard.findMany({ where: { userId }, select: CARD_SELECT, orderBy: { id: 'desc' } });
            cards.sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1));
            return res.send({ user, results: cards });
        } catch (e) {
            return fail(res, e);
        }
    },

    // POST /api/user/:id/cards { cardNo, revokeOthers } — revokeOthers = lost / replaced card
    bind: async (req, res) => {
        try {
            const userId = posInt(req.params.id);
            const cardNo = normalizeCardNo(req.body.cardNo);
            const actorId = req.user.sub;
            const created = await prisma.$transaction(async (tx) => {
                const user = userId && (await tx.user.findUnique({ where: { id: userId }, select: { id: true, status: true } }));
                if (!user) throw new HttpError(404, 'ไม่พบผู้ใช้');
                const err = cardBindError({ user, cardNo, holder: cardNo ? await activeHolder(tx, cardNo) : null });
                if (err) throw new HttpError(400, err);
                if (req.body.revokeOthers === true) {
                    const others = await tx.employeeCard.findMany({ where: { userId, status: 'active' }, select: { id: true, cardNo: true } });
                    const now = new Date();
                    for (const o of others) {
                        await tx.employeeCard.update({ where: { id: o.id }, data: { status: 'revoked', revokedAt: now } });
                        await logAudit(tx, { entityType: 'EmployeeCard', entityId: o.id, action: 'update', actorId, changes: { status: { from: 'active', to: 'revoked' }, cardNo: { from: null, to: o.cardNo }, reason: { from: null, to: 'แทนด้วยบัตรใหม่' } } });
                    }
                }
                const c = await tx.employeeCard.create({ data: { userId, cardNo, status: 'active' }, select: CARD_SELECT });
                await logAudit(tx, { entityType: 'EmployeeCard', entityId: c.id, action: 'create', actorId, after: { userId, cardNo } });
                return c;
            });
            return res.send({ message: 'success', result: created });
        } catch (e) {
            return fail(res, e);
        }
    },

    // PUT /api/card/:id/revoke
    revoke: async (req, res) => {
        try {
            const id = posInt(req.params.id);
            await prisma.$transaction(async (tx) => {
                const c = id && (await tx.employeeCard.findUnique({ where: { id }, select: { id: true, cardNo: true, userId: true } }));
                if (!c) throw new HttpError(404, 'ไม่พบบัตร');
                const upd = await tx.employeeCard.updateMany({ where: { id, status: 'active' }, data: { status: 'revoked', revokedAt: new Date() } });
                if (upd.count === 0) throw new HttpError(409, 'บัตรนี้ถูกยกเลิกไปแล้ว');
                await logAudit(tx, { entityType: 'EmployeeCard', entityId: id, action: 'update', actorId: req.user.sub, changes: { status: { from: 'active', to: 'revoked' }, cardNo: { from: null, to: c.cardNo } } });
            });
            return res.send({ message: 'success' });
        } catch (e) {
            return fail(res, e);
        }
    },

    // GET /api/login-log — filters in utils/cardAdmin.loginLogWhere, newest first, 50 per page.
    // Unknown-card rows say whether that number has been registered since (who holds it now).
    loginLog: async (req, res) => {
        try {
            const f = loginLogWhere(req.query);
            if (!f.ok) throw new HttpError(400, f.message);
            const where = { AND: f.value };
            const page = Math.max(0, parseInt(req.query.page) || 0);
            const [total, rows] = await Promise.all([
                prisma.loginLog.count({ where }),
                prisma.loginLog.findMany({ where, orderBy: { id: 'desc' }, take: PAGE, skip: page * PAGE, include: { user: { select: { id: true, employeeCode: true, name: true } } } }),
            ]);
            const unknown = [...new Set(rows.filter((r) => r.failReason === 'UNKNOWN_CARD').map((r) => normalizeCardNo(r.identifier)).filter(Boolean))];
            const held = unknown.length
                ? await prisma.employeeCard.findMany({ where: { status: 'active', cardNo: { in: unknown } }, select: { cardNo: true, user: { select: { employeeCode: true, name: true } } } })
                : [];
            const holderOf = Object.fromEntries(held.map((h) => [h.cardNo, h.user]));
            const results = rows.map((r) => ({ ...r, cardHolderNow: r.failReason === 'UNKNOWN_CARD' ? (holderOf[r.identifier] ?? null) : undefined }));
            return res.send({ total, page, pageSize: PAGE, results });
        } catch (e) {
            return fail(res, e);
        }
    },
};
