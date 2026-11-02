const jwt = require('jsonwebtoken');

// While a user is flagged mustChangePassword, block everything except changing the
// password / logging out — so a forced reset can't be skipped.
const CHANGE_PASSWORD_ALLOWED_PATHS = ['/api/auth/change-password', '/api/auth/logout'];

// Verifies the access token and attaches the decoded payload to req.user
// ({ sub, name, roles, permissions, mustChangePassword }). Mount on every protected route.
function authGuard(req, res, next) {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).send({ error: 'No token provided' });
    try {
        req.user = jwt.verify(token, process.env.SECRET_KEY);
    } catch (e) {
        return res.status(401).send({ error: 'Invalid token' });
    }

    if (req.user.mustChangePassword && !CHANGE_PASSWORD_ALLOWED_PATHS.includes(req.path)) {
        return res.status(403).send({ error: 'PASSWORD_CHANGE_REQUIRED' });
    }
    next();
}

module.exports = authGuard;
