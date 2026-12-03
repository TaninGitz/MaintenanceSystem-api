const bcrypt = require('bcryptjs');
const prisma = require('../utils/prismaClient');
const {
    signAccessToken,
    hashToken,
    generateRefreshToken,
    REFRESH_COOKIE_NAME,
    REFRESH_COOKIE_PATH,
    refreshCookieOptions,
} = require('../utils/tokenUtils');
const { idleTimeoutMs, normalizeLoginMethod } = require('../utils/sessionPolicy');
const settings = require('../utils/settings');
const { normalizeCardNo } = require('../utils/cardNo');
const { recordLogin } = require('../utils/loginLog');
const { deptIdsOf } = require('../utils/userDepartments');

// Flatten a user's roles → role names + a de-duped permission code list, both embedded
// in the access token so requirePermission() authorizes without a DB round-trip.
async function loadUserAuth(userId) {
    const user = await prisma.user.findFirst({
        where: { id: userId, status: 'use' },
        include: {
            authCredential: true,
            roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } },
            // B25 — looked-after departments; a deleted department no longer counts
            extraDepartments: { where: { department: { status: 'use' } }, select: { departmentId: true } },
        },
    });
    if (!user) return null;

    const roles = user.roles.map((ur) => ur.role.name);
    const permissions = [
        ...new Set(user.roles.flatMap((ur) => ur.role.permissions.map((rp) => rp.permission.code))),
    ];
    const departmentIds = deptIdsOf(user.departmentId, user.extraDepartments.map((d) => d.departmentId));
    return { user, roles, permissions, departmentIds };
}

// Issue a fresh access token AND rotate the refresh token (delete the presented one,
// persist the hash of a brand-new one, set it as an httpOnly cookie). Returns the JSON
// body the frontend expects. `oldTokenHash` is null on first login. `loginMethod` is
// carried across rotations so a card session stays a card session (5-min idle).
async function issueSession(res, auth, oldTokenHash, loginMethod) {
    const mustChangePassword = auth.user.authCredential?.mustChangePassword ?? false;
    const accessToken = signAccessToken({
        userId: auth.user.id,
        name: auth.user.name,
        employeeCode: auth.user.employeeCode,
        departmentId: auth.user.departmentId,
        departmentIds: auth.departmentIds,
        roles: auth.roles,
        permissions: auth.permissions,
        mustChangePassword,
        loginMethod,
    });

    const idleMs = idleTimeoutMs(loginMethod, await settings.load()); // B12d system setting
    const refresh = generateRefreshToken(idleMs);
    await prisma.$transaction(async (tx) => {
        if (oldTokenHash) await tx.refreshToken.deleteMany({ where: { tokenHash: oldTokenHash } });
        await tx.refreshToken.create({
            data: { userId: auth.user.id, tokenHash: refresh.tokenHash, loginMethod, expiresAt: refresh.expiresAt },
        });
    });
    res.cookie(REFRESH_COOKIE_NAME, refresh.token, refreshCookieOptions(idleMs));

    return {
        message: 'success',
        accessToken,
        user: {
            id: auth.user.id,
            name: auth.user.name,
            employeeCode: auth.user.employeeCode,
            departmentId: auth.user.departmentId,
            departmentIds: auth.departmentIds, // B25 — the report page's default scope
            roles: auth.roles,
            hasPhoto: !!auth.user.photoPath, // B19 — never the path itself
        },
        mustChangePassword,
        loginMethod,
        idleTimeoutSec: idleMs / 1000,
    };
}

module.exports = {
    login: async (req, res) => {
        try {
            // Login id = User.employeeCode (B2a). Same message for every miss — don't reveal
            // whether the employee code exists.
            const employeeCode = String(req.body.employeeCode ?? '').trim();
            const password = String(req.body.password ?? '');
            const log = (entry) => recordLogin(req, { method: 'password', identifier: employeeCode, ...entry });
            const denied = async (failReason, userId) => {
                await log({ success: false, failReason, userId });
                return res.status(401).send({ message: 'รหัสพนักงานหรือรหัสผ่านไม่ถูกต้อง' });
            };
            if (!employeeCode || !password) return denied('INVALID_INPUT');

            const user = await prisma.user.findUnique({ where: { employeeCode }, include: { authCredential: true } });
            const cred = user?.authCredential;
            if (!cred) return denied('UNKNOWN_USER');

            const ok = await bcrypt.compare(password, cred.passwordHash);
            if (!ok) return denied('WRONG_PASSWORD', user.id);

            const auth = await loadUserAuth(cred.userId);
            if (!auth) {
                await log({ success: false, failReason: 'INACTIVE_USER', userId: user.id });
                return res.status(401).send({ message: 'บัญชีนี้ถูกปิดใช้งาน' });
            }

            const body = await issueSession(res, auth, null, 'password');
            await log({ success: true, userId: user.id });
            return res.send(body);
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // Tap-to-login with an RFID card (B2b). The browser decides "this was a card reader,
    // not a person typing" by keystroke speed; the server can't, so it only trusts that the
    // number belongs to an active card of an active user. Card numbers are printed on the
    // card — cardLoginLimiter throttles guessing (failed attempts only).
    cardLogin: async (req, res) => {
        try {
            const raw = req.body.cardNo;
            const cardNo = normalizeCardNo(raw);
            const log = (entry) => recordLogin(req, { method: 'card', identifier: cardNo ?? String(raw ?? ''), ...entry });
            const denied = async (failReason, userId) => {
                await log({ success: false, failReason, userId });
                return res.status(401).send({ message: 'ไม่พบบัตรนี้ในระบบ หรือบัตรถูกยกเลิกแล้ว' });
            };
            if (!cardNo) return denied('INVALID_INPUT');

            const card = await prisma.employeeCard.findFirst({ where: { cardNo, status: 'active' } });
            if (!card) {
                // Revoked vs never-registered: same message to the tapper, but tell them apart in the log.
                const revoked = await prisma.employeeCard.findFirst({ where: { cardNo }, orderBy: { id: 'desc' } });
                return revoked ? denied('REVOKED_CARD', revoked.userId) : denied('UNKNOWN_CARD');
            }

            const auth = await loadUserAuth(card.userId);
            if (!auth) {
                await log({ success: false, failReason: 'INACTIVE_USER', userId: card.userId });
                return res.status(401).send({ message: 'บัญชีนี้ถูกปิดใช้งาน' });
            }

            const body = await issueSession(res, auth, null, 'card');
            await log({ success: true, userId: card.userId });
            return res.send(body);
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // Exchange the httpOnly refresh cookie for a new access token (called on page reload
    // or after a 401). Rejects expired/unknown tokens.
    refresh: async (req, res) => {
        try {
            const raw = req.cookies?.[REFRESH_COOKIE_NAME];
            if (!raw) return res.status(401).send({ message: 'Session หมดอายุ กรุณาเข้าสู่ระบบใหม่' });

            const tokenHash = hashToken(raw);
            const stored = await prisma.refreshToken.findUnique({ where: { tokenHash } });
            if (!stored || stored.expiresAt < new Date()) {
                return res.status(401).send({ message: 'Session หมดอายุ กรุณาเข้าสู่ระบบใหม่' });
            }

            const auth = await loadUserAuth(stored.userId);
            if (!auth) return res.status(401).send({ message: 'บัญชีนี้ถูกปิดใช้งาน' });

            return res.send(await issueSession(res, auth, tokenHash, normalizeLoginMethod(stored.loginMethod)));
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    logout: async (req, res) => {
        try {
            const raw = req.cookies?.[REFRESH_COOKIE_NAME];
            if (raw) await prisma.refreshToken.deleteMany({ where: { tokenHash: hashToken(raw) } });
            res.clearCookie(REFRESH_COOKIE_NAME, { path: REFRESH_COOKIE_PATH });
            return res.send({ message: 'success' });
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },

    // Runs behind authGuard. Verifies the old password, stores a new hash, clears the
    // mustChangePassword flag, and re-issues a session with the updated flag.
    changePassword: async (req, res) => {
        try {
            const { oldPassword, newPassword } = req.body;
            if (!newPassword || newPassword.length < 6) {
                return res.status(400).send({ message: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร' });
            }
            const userId = req.user.sub;
            const cred = await prisma.authCredential.findUnique({ where: { userId } });
            if (!cred) return res.status(404).send({ message: 'ไม่พบบัญชีผู้ใช้' });

            const ok = await bcrypt.compare(oldPassword, cred.passwordHash);
            if (!ok) return res.status(400).send({ message: 'รหัสผ่านปัจจุบันไม่ถูกต้อง' });

            await prisma.authCredential.update({
                where: { userId },
                data: { passwordHash: await bcrypt.hash(newPassword, 10), mustChangePassword: false },
            });

            const auth = await loadUserAuth(userId);
            return res.send(await issueSession(res, auth, null, normalizeLoginMethod(req.user.loginMethod)));
        } catch (e) {
            return res.status(500).send({ message: e.message });
        }
    },
};
