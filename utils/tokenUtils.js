const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const ACCESS_TOKEN_EXPIRES_IN = '15m';

// Short-lived access token — carries roles + permissions so requirePermission() can
// authorize per-route without a DB hit. Keep the payload small.
// employeeCode/departmentId let the UI show who's in and scope "my department" views (spec §3).
// departmentIds (B25) = home + looked-after departments — what every "my department" rule checks.
// loginMethod ('password' | 'card') drives the idle timeout (B2c).
function signAccessToken({ userId, name, employeeCode, departmentId, departmentIds, roles, permissions, mustChangePassword, loginMethod }) {
    return jwt.sign(
        { sub: userId, name, employeeCode, departmentId, departmentIds, roles, permissions, mustChangePassword, loginMethod },
        process.env.SECRET_KEY,
        { expiresIn: ACCESS_TOKEN_EXPIRES_IN }
    );
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

// Refresh token — the raw value goes to an httpOnly cookie, only the HASH is stored in
// the DB (so a DB leak can't be replayed). Rotated on every refresh, and each rotation
// slides the expiry to now + idle timeout of the login method (`idleMs` from
// utils/sessionPolicy.idleTimeoutMs with the loaded system settings — B12d).
function generateRefreshToken(idleMs, now = new Date()) {
    const token = crypto.randomBytes(64).toString('hex');
    return {
        token,
        tokenHash: hashToken(token),
        expiresAt: new Date(now.getTime() + idleMs),
    };
}

const REFRESH_COOKIE_NAME = 'refreshToken';
const REFRESH_COOKIE_PATH = '/api/auth';

function refreshCookieOptions(idleMs) {
    return {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production', // HTTPS-only in prod
        path: REFRESH_COOKIE_PATH,
        maxAge: idleMs,
    };
}

module.exports = {
    signAccessToken,
    hashToken,
    generateRefreshToken,
    REFRESH_COOKIE_NAME,
    REFRESH_COOKIE_PATH,
    refreshCookieOptions,
};
