// Seed the RBAC core from utils/rbacMatrix.js (spec §3.1): permissions, the 6 roles with their
// permissions, and one admin user (employeeCode: admin / password: admin123, forced to change
// on first login). Idempotent — safe to run repeatedly. Run with: npm run seed
//
// ADDITIVE ONLY: grants missing role→permission links but never removes existing ones, so a
// re-run can't wipe permissions an admin adjusted later. Removing a grant = do it explicitly.
const bcrypt = require('bcryptjs');
const prisma = require('../utils/prismaClient');
const { ROLES, PERMISSIONS, ROLE_PERMISSIONS } = require('../utils/rbacMatrix');

async function main() {
    // 1) Permissions
    for (const p of PERMISSIONS) {
        await prisma.permission.upsert({ where: { code: p.code }, update: { description: p.description }, create: p });
    }
    const permIdByCode = Object.fromEntries((await prisma.permission.findMany()).map((p) => [p.code, p.id]));

    // 2) Roles
    const roleIdByName = {};
    for (const name of ROLES) {
        // findFirst + create (not upsert): roles.name is a FILTERED unique index, which Prisma's
        // upsert-by-unique can't target reliably.
        let role =
            (await prisma.role.findFirst({ where: { name, status: 'use' } })) ??
            (await prisma.role.create({ data: { name } }));
        // SQL Server's default collation is case-INSENSITIVE, so 'ADMIN' also matches the
        // template's legacy "Admin" row — normalise the spelling (JWT role names must match exactly).
        if (role.name !== name) {
            console.log(`Renamed role ${role.name} → ${name}.`);
            role = await prisma.role.update({ where: { id: role.id }, data: { name } });
        }
        roleIdByName[name] = role.id;

        for (const code of ROLE_PERMISSIONS[name]) {
            const key = { roleId: role.id, permissionId: permIdByCode[code] };
            await prisma.rolePermission.upsert({ where: { roleId_permissionId: key }, update: {}, create: key });
        }
    }

    // 3) Admin user + credential (mustChangePassword forces a reset on first login)
    const existing = await prisma.user.findUnique({ where: { employeeCode: 'admin' } });
    if (!existing) {
        const user = await prisma.user.create({ data: { employeeCode: 'admin', name: 'Administrator' } });
        await prisma.userRole.create({ data: { userId: user.id, roleId: roleIdByName.ADMIN } });
        await prisma.authCredential.create({
            data: { userId: user.id, passwordHash: await bcrypt.hash('admin123', 10), mustChangePassword: true },
        });
        console.log('Seeded admin user (admin / admin123 — change on first login).');
    } else {
        console.log('Admin user already exists — skipped.');
    }

    console.log('Seed complete.');
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());
