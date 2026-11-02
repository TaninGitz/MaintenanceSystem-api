// DEV ONLY — demo departments + one user per role (+ one inactive user) for trying out
// permissions. Password for all: demo1234 (no forced change). Run AFTER `npm run seed`:
//   npm run seed:demo
// Idempotent: existing employeeCodes are skipped. Refuses to run with NODE_ENV=production.
const bcrypt = require('bcryptjs');
const prisma = require('../utils/prismaClient');

const DEPARTMENTS = [
    { code: 'PROD1', name: 'ฝ่ายผลิต 1' },
    { code: 'MT', name: 'ซ่อมบำรุง' },
];

const USERS = [
    { employeeCode: 'req01', name: 'สมชาย ใจดี', role: 'REQUESTER', dept: 'PROD1' },
    { employeeCode: 'lead01', name: 'สมศักดิ์ รักงาน', role: 'REQUESTER_LEAD', dept: 'PROD1' },
    { employeeCode: 'tech01', name: 'วีระ กล้าหาญ', role: 'TECHNICIAN', dept: 'MT' },
    { employeeCode: 'leader01', name: 'ประยุทธ์ มั่นคง', role: 'LEADER', dept: 'MT' },
    { employeeCode: 'sup01', name: 'ประเสริฐ มีสุข', role: 'SUPERVISOR', dept: 'MT' },
    { employeeCode: 'off01', name: 'ผู้ใช้ ปิดใช้งาน', role: 'REQUESTER', dept: 'PROD1', status: 'inactive' },
];

async function main() {
    if (process.env.NODE_ENV === 'production') throw new Error('seed-demo is for development only');

    const deptId = {};
    for (const d of DEPARTMENTS) {
        const row =
            (await prisma.department.findFirst({ where: { code: d.code, status: 'use' } })) ??
            (await prisma.department.create({ data: d }));
        deptId[d.code] = row.id;
    }

    const passwordHash = await bcrypt.hash('demo1234', 10);
    for (const u of USERS) {
        if (await prisma.user.findUnique({ where: { employeeCode: u.employeeCode } })) continue;
        const role = await prisma.role.findFirst({ where: { name: u.role, status: 'use' } });
        if (!role) throw new Error(`Role ${u.role} missing — run \`npm run seed\` first`);

        await prisma.$transaction(async (tx) => {
            const user = await tx.user.create({
                data: { employeeCode: u.employeeCode, name: u.name, departmentId: deptId[u.dept], status: u.status ?? 'use' },
            });
            await tx.userRole.create({ data: { userId: user.id, roleId: role.id } });
            await tx.authCredential.create({ data: { userId: user.id, passwordHash, mustChangePassword: false } });
        });
        console.log(`  + ${u.employeeCode} (${u.role})`);
    }
    console.log('Demo seed complete — password for all demo users: demo1234');
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());
