const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const ACCESS_TOKEN_EXPIRES_IN = '15m';
const REFRESH_TOKEN_EXPIRES_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// Short-lived access token — carries roles + permissions so requirePermission() can
// authorize per-route without a DB hit. Keep the payload small.
function signAccessToken({ userId, name, roles, permissions, mustChangePassword }) {
    return jwt.sign(
        { sub: userId, name, roles, permissions, mustChangePassword },
        process.env.SECRET_KEY,
        { expiresIn: ACCESS_TOKEN_EXPIRES_IN }
    );
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

// Long-lived refresh token — the raw value goes to an httpOnly cookie, only the HASH
// is stored in the DB (so a DB leak can't be replayed). Rotated on every refresh.
function generateRefreshToken() {
    const token = crypto.randomBytes(64).toString('hex');
    return {
        token,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_EXPIRES_MS),
    };
}

const REFRESH_COOKIE_NAME = 'refreshToken';
const REFRESH_COOKIE_OPTIONS = {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production', // HTTPS-only in prod
    path: '/api/auth',
    maxAge: REFRESH_TOKEN_EXPIRES_MS,
};

module.exports = {
    signAccessToken,
    hashToken,
    generateRefreshToken,
    REFRESH_COOKIE_NAME,
    REFRESH_COOKIE_OPTIONS,
    REFRESH_TOKEN_EXPIRES_MS,
};
