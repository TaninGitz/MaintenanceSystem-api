// Session lifetime per login method (spec §4.2). Card logins happen on shared line PCs,
// so they idle out fast; password logins are personal devices. The refresh token slides
// to now + idle timeout on every rotation, so a tab closed without logging out dies on
// the server too (the frontend idle timer only covers open tabs).
// The timeouts are system settings (B12d: IDLE_CARD_MIN / IDLE_PASSWORD_HOURS, utils/settingDefs)
// — callers pass the loaded settings `S`; a change applies from the next login / rotation.
const LOGIN_METHODS = ['password', 'card'];

function idleTimeoutMs(loginMethod, S) {
    if (!S) throw new Error('idleTimeoutMs needs the system settings');
    if (loginMethod === 'card') return S.IDLE_CARD_MIN * 60 * 1000;
    if (loginMethod === 'password') return S.IDLE_PASSWORD_HOURS * 60 * 60 * 1000;
    throw new Error(`Unknown login method: ${loginMethod}`);
}

// Rows/tokens created before B2c carry no method — treat them as password sessions.
function normalizeLoginMethod(value) {
    return LOGIN_METHODS.includes(value) ? value : 'password';
}

module.exports = { LOGIN_METHODS, idleTimeoutMs, normalizeLoginMethod };
