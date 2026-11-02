// Route-level RBAC. Use AFTER authGuard so req.user.permissions is populated from the
// JWT. Example: app.get('/api/user/list', authGuard, requirePermission('user.manage'), ...)
function requirePermission(code) {
    return (req, res, next) => {
        if (!req.user?.permissions?.includes(code)) {
            return res.status(403).send({ error: 'Forbidden' });
        }
        next();
    };
}

module.exports = requirePermission;
