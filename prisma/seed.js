// Seed the RBAC core: permissions, an Admin role that has all of them, and one admin
// user (username: admin / password: admin123, forced to change on first login).
// Idempotent — safe to run repeatedly (uses upsert). Run with: npm run seed
const bcrypt = require('bcryptjs');
const prisma = require('../utils/prismaClient');

// Add a permission code here for each resource you build (e.g. 'user.manage').
const PERMISSIONS = [
    { code: 'example.manage', description: 'Manage the Example resource' },
    { code: 'user.manage', description: 'Manage users' },
    { code: 'role.manage', description: 'Manage roles and permissions' },
    { code: 'audit.view', description: 'View the audit trail log' },
];

async function main() {
    // 1) Permissions
    for (const p of PERMISSIONS) {
        await prisma.permission.upsert({ where: { code: p.code }, update: { description: p.description }, create: p });
    }
    const allPermissions = await prisma.permission.findMany();

    // 2) Admin role with every permission
    const adminRole = await prisma.role.upsert({
        where: { name: 'Admin' },
        update: {},
        create: { name: 'Admin', status: 'use' },
    });
    for (const perm of allPermissions) {
        await prisma.rolePermission.upsert({
            where: { roleId_permissionId: { roleId: adminRole.id, permissionId: perm.id } },
            update: {},
            create: { roleId: adminRole.id, permissionId: perm.id },
        });
    }

    // 3) Admin user + credential (mustChangePassword forces a reset on first login)
    const existing = await prisma.authCredential.findUnique({ where: { username: 'admin' } });
    if (!existing) {
        const user = await prisma.user.create({ data: { name: 'Administrator', status: 'use' } });
        await prisma.userRole.create({ data: { userId: user.id, roleId: adminRole.id } });
        await prisma.authCredential.create({
            data: {
                userId: user.id,
                username: 'admin',
                passwordHash: await bcrypt.hash('admin123', 10),
                mustChangePassword: true,
            },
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
