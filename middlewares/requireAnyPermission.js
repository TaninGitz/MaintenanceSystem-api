// Route-level RBAC — passes if the caller holds AT LEAST ONE of the given codes (vs
// requirePermission which needs one exact code). Use AFTER authGuard.
//
// Use case: read-only "dropdown data" list endpoints that several forms legitimately need
// without holding that module's own manage permission. e.g. a Create-X form needs the
// names from modules A/B/C to populate its pickers, but a role scoped to just `x.manage`
// has no reason to also hold `a.manage`, `b.manage`, ... Guard those list endpoints with
// requireAnyPermission('x.manage', 'a.manage', ...) so any of the forms can load them.
function requireAnyPermission(...codes) {
    return (req, res, next) => {
        const granted = req.user?.permissions || [];
        if (!codes.some((code) => granted.includes(code))) {
            return res.status(403).send({ error: 'Forbidden' });
        }
        next();
    };
}

module.exports = requireAnyPermission;
