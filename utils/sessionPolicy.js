// Session lifetime per login method (spec §4.2). Card logins happen on shared line PCs,
// so they idle out fast; password logins are personal devices. The refresh token slides
// to now + idle timeout on every rotation, so a tab closed without logging out dies on
// the server too (the frontend idle timer only covers open tabs).
// TODO(B12): read these from SystemSetting instead of constants.
const LOGIN_METHODS = ['password', 'card'];

const IDLE_TIMEOUT_MS = {
    card: 5 * 60 * 1000,
    password: 8 * 60 * 60 * 1000,
};

function idleTimeoutMs(loginMethod) {
    const ms = IDLE_TIMEOUT_MS[loginMethod];
    if (!ms) throw new Error(`Unknown login method: ${loginMethod}`);
    return ms;
}

function refreshExpiresAt(loginMethod, now = new Date()) {
    return new Date(now.getTime() + idleTimeoutMs(loginMethod));
}

// Rows/tokens created before B2c carry no method — treat them as password sessions.
function normalizeLoginMethod(value) {
    return LOGIN_METHODS.includes(value) ? value : 'password';
}

module.exports = { LOGIN_METHODS, idleTimeoutMs, refreshExpiresAt, normalizeLoginMethod };
