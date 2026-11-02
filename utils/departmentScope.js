// ============================================================================
//  Data-scoping pattern (ported from E-Testing). Restricts an actor to rows their
//  own department "owns", while a privileged permission bypasses the restriction and
//  sees everything. Generic shape — rename to fit your domain:
//   - `departmentId`     → whatever ownership field your rows carry (siteId, teamId, ...)
//   - `SCOPE_BYPASS`     → the permission that means "see all" (Admin-only in E-Testing)
//   - `user`             = the decoded JWT payload (req.user): { departmentId, permissions }
//
//  Delete this file if your project has no per-owner scoping. If you keep it, add the
//  ownership field to the JWT payload (AuthController) so req.user carries it.
// ============================================================================

const SCOPE_BYPASS = 'scope.manageAll'; // rename to your project's "see everything" permission

// True when the actor may see/edit a row owned by `departmentId` (which may itself be null —
// a row created by an actor with no department of their own).
function canAccessDepartment(user, departmentId) {
    if (user.permissions?.includes(SCOPE_BYPASS)) return true;
    return (user.departmentId ?? null) === (departmentId ?? null);
}

// Prisma `where` fragment to spread into a list/get query — `{}` (no restriction) for an
// actor who can bypass, otherwise an exact ownership match (including null).
//   e.g.  prisma.example.findMany({ where: { status: 'use', ...departmentWhere(req.user) } })
function departmentWhere(user) {
    if (user.permissions?.includes(SCOPE_BYPASS)) return {};
    return { departmentId: user.departmentId ?? null };
}

module.exports = { canAccessDepartment, departmentWhere, SCOPE_BYPASS };
