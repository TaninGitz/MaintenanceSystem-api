const bcrypt = require('bcryptjs');
const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateUserInput, guardUserChange, tempPassword, sameRoles } = require('../utils/userInput');

// ผู้ใช้ (B12a, spec §4.2–§4.3). Routes: user.manage (ADMIN). Rules in utils/userInput (pure).
// - never delete: status 'use' / 'inactive'; the employee code is the login id, never reused
// - create / reset password → a temporary password returned ONCE (only its hash is stored),
//   mustChangePassword = true
// - deactivate / role change / reset → the user's refresh tokens are deleted, so the next
//   refresh (≤ 15 min, access token life) signs them out / picks up the new permissions
// - "last active ADMIN": every change that could remove one locks the ADMIN role row first
//   (no-op UPDATE) and counts inside the same transaction — two admins at once run in turn
const LIST_MAX = 1000;
const DUPLICATE = 'รหัสพนักงานนี้มีอยู่แล้ว (รวมผู้ที่ปิดใช้งานแล้ว — รหัสใช้ซ้ำไม่ได้)';
const NOT_FOUND = 'ไม่พบผู้ใช้';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
function fail(res, e) {
    if (e instanceof HttpError) return res.status(e.status).send({ message: e.message });
    if (e?.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
    return res.status(500).send({ message: e.message });
}

const posInt = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);
const ROLE_NAMES = { roles: { select: { role: { select: { name: true, status: true } } } } };
const roleNames = (u) => u.roles.filter((r) => r.role.status === 'use').map((r) => r.role.name).sort();

async function lockAdmins(tx) {
    await tx.$executeRaw`UPDATE [dbo].[roles] SET [status] = [status] WHERE [name] = 'ADMIN' AND [status] = 'use'`;
}
const countActiveAdmins = (tx) => tx.user.count({ where: { status: 'use', roles: { some: { role: { status: 'use', name: 'ADMIN' } } } } });

async function loadTarget(tx, id) {
    const u = await tx.user.findUnique({ where: { id }, include: ROLE_NAMES });
    if (!u) throw new HttpError(404, NOT_FOUND);
    return { ...u, roleList: roleNames(u) };
}

// Role names → ids (SQL Server compares case-insensitively — match names exactly in JS).
async function roleIds(tx, names) {
    const rows = await tx.role.findMany({ where: { status: 'use' }, select: { id: true, name: true } });
    const ids = names.map((n) => rows.find((r) => r.name === n)?.id);
    if (ids.some((x) => !x)) throw new HttpError(400, 'Role ไม่ถูกต้อง');
    return ids;
}

async function checkDepartment(tx, departmentId) {
    if (departmentId && !(await tx.department.findFirst({ where: { id: departmentId, status: 'use' }, select: { id: true } }))) {
        throw new HttpError(400, 'ไม่พบแผนก หรือถูกลบแล้ว');
    }
}

const revokeSessions = (tx, userId) => tx.refreshToken.deleteMany({ where: { userId } });
const hashTemp = async () => {
    const plain = tempPassword();
    return { plain, hash: await bcrypt.hash(plain, 10) };
};

module.exports = {
    // ?q= (code / name) &status=use|inactive &departmentId= &role=
    list: async (req, res) => {
        try {
            const and = [];
            const q = String(req.query.q ?? '').trim();
            if (q) and.push({ OR: [{ employeeCode: { contains: q } }, { name: { contains: q } }] });
            if (['use', 'inactive'].includes(req.query.status)) and.push({ status: req.query.status });
            const dep = posInt(req.query.departmentId);
            if (dep) and.push({ departmentId: dep });
            if (req.query.role) and.push({ roles: { some: { role: { status: 'use', name: String(req.query.role) } } } });
            const where = { AND: and };
            const [total, rows] = await Promise.all([
                prisma.user.count({ where }),
                prisma.user.findMany({
                    where,
                    orderBy: { employeeCode: 'asc' },
                    take: LIST_MAX,
                    include: {
                        ...ROLE_NAMES,
                        department: { select: { id: true, code: true, name: true, status: true } },
                        authCredential: { select: { mustChangePassword: true } },
                        _count: { select: { cards: { where: { status: 'active' } } } },
                    },
                }),
            ]);
            const results = rows.map(({ roles, authCredential, _count, ...u }) => ({
                ...u,
                roles: roleNames({ roles }),
                hasPassword: !!authCredential,
                mustChangePassword: authCredential?.mustChangePassword ?? false,
                activeCards: _count.cards,
            }));
            return res.send({ total, results });
        } catch (e) {
            return fail(res, e);
        }
    },

    // body { employeeCode, name, departmentId, roles[] } → { id, tempPassword } (shown once)
    create: async (req, res) => {
        try {
            const input = validateUserInput(req.body, { create: true });
            if (!input.ok) throw new HttpError(400, input.message);
            const v = input.value;
            const pw = await hashTemp();
            const created = await prisma.$transaction(async (tx) => {
                if (await tx.user.findFirst({ where: { employeeCode: v.employeeCode }, select: { id: true } })) throw new HttpError(400, DUPLICATE);
                await checkDepartment(tx, v.departmentId);
                const ids = await roleIds(tx, v.roles);
                const u = await tx.user.create({ data: { employeeCode: v.employeeCode, name: v.name, departmentId: v.departmentId, status: 'use' } });
                await tx.userRole.createMany({ data: ids.map((roleId) => ({ userId: u.id, roleId })) });
                await tx.authCredential.create({ data: { userId: u.id, passwordHash: pw.hash, mustChangePassword: true } });
                await logAudit(tx, { entityType: 'User', entityId: u.id, action: 'create', actorId: req.user.sub, after: { employeeCode: u.employeeCode, name: u.name, departmentId: u.departmentId, roles: v.roles.join(', ') } });
                return u;
            });
            return res.send({ message: 'success', result: { id: created.id, tempPassword: pw.plain } });
        } catch (e) {
            return fail(res, e);
        }
    },

    // body { id, name, departmentId, roles[], updatedAt? } — the employee code never changes
    update: async (req, res) => {
        try {
            const id = posInt(req.body.id);
            if (!id) throw new HttpError(400, NOT_FOUND);
            const input = validateUserInput(req.body, { create: false });
            if (!input.ok) throw new HttpError(400, input.message);
            const v = input.value;
            await prisma.$transaction(async (tx) => {
                await lockAdmins(tx);
                const t = await loadTarget(tx, id);
                const err = guardUserChange({ actorId: req.user.sub, target: { id: t.id, status: t.status, roles: t.roleList }, next: { roles: v.roles }, activeAdmins: await countActiveAdmins(tx) });
                if (err) throw new HttpError(400, err);
                await checkDepartment(tx, v.departmentId);
                const ids = await roleIds(tx, v.roles);
                const upd = await tx.user.updateMany({ where: { id, ...(req.body.updatedAt ? { updatedAt: new Date(req.body.updatedAt) } : {}) }, data: { name: v.name, departmentId: v.departmentId } });
                if (upd.count === 0) throw new HttpError(409, STALE);
                const rolesChanged = !sameRoles(t.roleList, v.roles);
                if (rolesChanged) {
                    await tx.userRole.deleteMany({ where: { userId: id } });
                    await tx.userRole.createMany({ data: ids.map((roleId) => ({ userId: id, roleId })) });
                    await revokeSessions(tx, id); // new permissions at the next sign-in
                }
                await logAudit(tx, {
                    entityType: 'User', entityId: id, action: 'update', actorId: req.user.sub,
                    before: { name: t.name, departmentId: t.departmentId, roles: t.roleList.join(', ') },
                    after: { name: v.name, departmentId: v.departmentId, roles: [...v.roles].sort().join(', ') },
                });
            });
            return res.send({ message: 'success' });
        } catch (e) {
            return fail(res, e);
        }
    },

    // body { id, status: 'use' | 'inactive' }
    setStatus: async (req, res) => {
        try {
            const id = posInt(req.body.id);
            const status = req.body.status;
            if (!id || !['use', 'inactive'].includes(status)) throw new HttpError(400, 'ข้อมูลไม่ถูกต้อง');
            await prisma.$transaction(async (tx) => {
                await lockAdmins(tx);
                const t = await loadTarget(tx, id);
                if (t.status === status) return;
                const err = guardUserChange({ actorId: req.user.sub, target: { id: t.id, status: t.status, roles: t.roleList }, next: { status }, activeAdmins: await countActiveAdmins(tx) });
                if (err) throw new HttpError(400, err);
                await tx.user.update({ where: { id }, data: { status } });
                if (status === 'inactive') await revokeSessions(tx, id);
                await logAudit(tx, { entityType: 'User', entityId: id, action: 'update', actorId: req.user.sub, changes: { status: { from: t.status, to: status } } });
            });
            return res.send({ message: 'success' });
        } catch (e) {
            return fail(res, e);
        }
    },

    // → { tempPassword } (shown once). Active users only; signs them out everywhere.
    resetPassword: async (req, res) => {
        try {
            const id = posInt(req.params.id);
            if (!id) throw new HttpError(404, NOT_FOUND);
            const pw = await hashTemp();
            await prisma.$transaction(async (tx) => {
                const t = await loadTarget(tx, id);
                if (t.status !== 'use') throw new HttpError(400, 'ผู้ใช้นี้ถูกปิดใช้งาน — เปิดใช้งานก่อน reset รหัสผ่าน');
                await tx.authCredential.upsert({
                    where: { userId: id },
                    create: { userId: id, passwordHash: pw.hash, mustChangePassword: true },
                    update: { passwordHash: pw.hash, mustChangePassword: true },
                });
                await revokeSessions(tx, id);
                // never the password itself
                await logAudit(tx, { entityType: 'User', entityId: id, action: 'update', actorId: req.user.sub, changes: { password: { from: null, to: 'reset (รหัสชั่วคราว)' } } });
            });
            return res.send({ message: 'success', result: { tempPassword: pw.plain } });
        } catch (e) {
            return fail(res, e);
        }
    },
};
