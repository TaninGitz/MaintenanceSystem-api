const bcrypt = require('bcryptjs');
const prisma = require('../utils/prismaClient');
const { logAudit } = require('../utils/auditLog');
const { validateUserInput, guardUserChange, tempPassword, sameRoles } = require('../utils/userInput');
const { IMPORT_MAX, templateSheets, parseImportRows, importSummary } = require('../utils/userImport');
const { sendExcelWorkbook, workbookBase64, readExcelUploadRows, cellValue } = require('../utils/excelHelper');
const { savePhoto, getFullPath, thumbnail } = require('../utils/storageProvider');
const { pickPhotoFile, thumbSizeOf } = require('../utils/photoFile');
const { parseExtraDepartmentIds } = require('../utils/userDepartments');

const PHOTO_BOX = 512; // B19 profile photo: fit inside 512×512 (shown ≤ 96 px; 512 covers 2×–4× screens)

// ผู้ใช้ (B12a, spec §4.2–§4.3). Routes: user.manage (ADMIN). Rules in utils/userInput (pure).
// - never delete: status 'use' / 'inactive'; the employee code is the login id, never reused
// - create / reset password → a temporary password returned ONCE (only its hash is stored),
//   mustChangePassword = true
// - deactivate / role change / reset → the user's refresh tokens are deleted, so the next
//   refresh (≤ 15 min, access token life) signs them out / picks up the new permissions
// - "last active ADMIN": every change that could remove one locks the ADMIN role row first
//   (no-op UPDATE) and counts inside the same transaction — two admins at once run in turn
const LIST_MAX = 1000;
const DUPLICATE = 'รหัสพนักงานนี้มีอยู่แล้ว (รวมผู้ที่ปิดใช้งานแล้ว — รหัสใช้ซ้ำไม่ได้)';
const NOT_FOUND = 'ไม่พบผู้ใช้';
const STALE = 'ข้อมูลนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่';

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
function fail(res, e) {
    if (e instanceof HttpError) return res.status(e.status).send({ message: e.message });
    if (e?.code === 'P2002') return res.status(400).send({ message: DUPLICATE });
    return res.status(500).send({ message: e.message });
}

const posInt = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);
const ROLE_NAMES = { roles: { select: { role: { select: { name: true, status: true } } } } };
const roleNames = (u) => u.roles.filter((r) => r.role.status === 'use').map((r) => r.role.name).sort();

async function lockAdmins(tx) {
    await tx.$executeRaw`UPDATE [dbo].[roles] SET [status] = [status] WHERE [name] = 'ADMIN' AND [status] = 'use'`;
}
const countActiveAdmins = (tx) => tx.user.count({ where: { status: 'use', roles: { some: { role: { status: 'use', name: 'ADMIN' } } } } });

async function loadTarget(tx, id) {
    const u = await tx.user.findUnique({ where: { id }, include: ROLE_NAMES });
    if (!u) throw new HttpError(404, NOT_FOUND);
    return { ...u, roleList: roleNames(u) };
}

// Role names → ids (SQL Server compares case-insensitively — match names exactly in JS).
async function roleIds(tx, names) {
    const rows = await tx.role.findMany({ where: { status: 'use' }, select: { id: true, name: true } });
    const ids = names.map((n) => rows.find((r) => r.name === n)?.id);
    if (ids.some((x) => !x)) throw new HttpError(400, 'Role ไม่ถูกต้อง');
    return ids;
}

async function checkDepartment(tx, departmentId) {
    if (departmentId && !(await tx.department.findFirst({ where: { id: departmentId, status: 'use' }, select: { id: true } }))) {
        throw new HttpError(400, 'ไม่พบแผนก หรือถูกลบแล้ว');
    }
}

const revokeSessions = (tx, userId) => tx.refreshToken.deleteMany({ where: { userId } });

// B25 — departments looked after besides the home one. Replaced as a whole; no sign-out needed: every
// token refresh (≤ 15 min) reloads them (AuthController.loadUserAuth).
async function checkDepartments(tx, ids) {
    if (!ids.length) return;
    const found = await tx.department.count({ where: { id: { in: ids }, status: 'use' } });
    if (found !== ids.length) throw new HttpError(400, 'ไม่พบแผนกที่ดูแลเพิ่ม หรือถูกลบแล้ว');
}
async function setExtraDepartments(tx, userId, ids) {
    await tx.userDepartment.deleteMany({ where: { userId } });
    if (ids.length) await tx.userDepartment.createMany({ data: ids.map((departmentId) => ({ userId, departmentId })) });
}
const idsText = (ids) => [...ids].sort((a, b) => a - b).join(', ') || '—';
const hashTemp = async () => {
    const plain = tempPassword();
    return { plain, hash: await bcrypt.hash(plain, 10) };
};

// ---- import (B12c) -----------------------------------------------------------------------------
// Everything parseImportRows needs, read in one go (codes / department codes compared lower-case:
// SQL Server is case-insensitive, so the DB would treat "e01" and "E01" as the same anyway).
async function importContext(client) {
    const [users, departments, cards] = await Promise.all([
        client.user.findMany({ select: { employeeCode: true } }),
        client.department.findMany({ where: { status: 'use' }, select: { id: true, code: true } }),
        client.employeeCard.findMany({ where: { status: 'active' }, select: { cardNo: true, user: { select: { employeeCode: true, name: true } } } }),
    ]);
    return {
        existingCodes: new Set(users.map((u) => u.employeeCode.toLowerCase())),
        departments: new Map(departments.map((d) => [d.code.toLowerCase(), { id: d.id, code: d.code }])),
        cardHolders: new Map(cards.map((c) => [c.cardNo, { employeeCode: c.user.employeeCode, name: c.user.name }])),
    };
}

class RowError extends Error {}

// One new user in its own transaction, re-checked under it (the preview may be minutes old, and
// another admin may have added the code / bound the card since). Returns the plain temp password.
async function createImported(r, actorId, roleIdOf) {
    const pw = await hashTemp(); // bcrypt outside the transaction
    await prisma.$transaction(async (tx) => {
        if (await tx.user.findFirst({ where: { employeeCode: r.employeeCode }, select: { id: true } })) throw new RowError('มีในระบบแล้ว (เพิ่งถูกเพิ่ม) — ไม่แก้ไข');
        if (r.departmentId && !(await tx.department.findFirst({ where: { id: r.departmentId, status: 'use' }, select: { id: true } }))) throw new RowError(`ไม่พบแผนก ${r.departmentCode} (หรือถูกลบแล้ว)`);
        if (r.cardNo) {
            const holder = await tx.employeeCard.findFirst({ where: { cardNo: r.cardNo, status: 'active' }, select: { user: { select: { employeeCode: true, name: true } } } });
            if (holder) throw new RowError(`บัตรนี้ใช้งานอยู่กับ ${holder.user.employeeCode} · ${holder.user.name}`);
        }
        const u = await tx.user.create({ data: { employeeCode: r.employeeCode, name: r.name, departmentId: r.departmentId, status: 'use' } });
        await tx.userRole.createMany({ data: r.roles.map((name) => ({ userId: u.id, roleId: roleIdOf(name) })) });
        await tx.authCredential.create({ data: { userId: u.id, passwordHash: pw.hash, mustChangePassword: true } });
        await logAudit(tx, { entityType: 'User', entityId: u.id, action: 'create', actorId, after: { employeeCode: u.employeeCode, name: u.name, departmentId: u.departmentId, roles: r.roles.join(', '), source: 'import' } });
        if (r.cardNo) {
            const c = await tx.employeeCard.create({ data: { userId: u.id, cardNo: r.cardNo, status: 'active' } });
            await logAudit(tx, { entityType: 'EmployeeCard', entityId: c.id, action: 'create', actorId, after: { userId: u.id, cardNo: r.cardNo, source: 'import' } });
        }
    });
    return pw.plain;
}

const PASSWORD_COLUMNS = [
    { header: 'รหัสพนักงาน', key: 'employeeCode', width: 16 },
    { header: 'ชื่อ', key: 'name', width: 28 },
    { header: 'รหัสผ่านชั่วคราว', key: 'password', width: 18 },
];

module.exports = {
    // ?q= (code / name) &status=use|inactive &departmentId= &role=
    list: async (req, res) => {
        try {
            const and = [];
            const q = String(req.query.q ?? '').trim();
            if (q) and.push({ OR: [{ employeeCode: { contains: q } }, { name: { contains: q } }] });
            if (['use', 'inactive'].includes(req.query.status)) and.push({ status: req.query.status });
            const dep = posInt(req.query.departmentId);
            if (dep) and.push({ departmentId: dep });
            if (req.query.role) and.push({ roles: { some: { role: { status: 'use', name: String(req.query.role) } } } });
            const where = { AND: and };
            const [total, rows] = await Promise.all([
                prisma.user.count({ where }),
                prisma.user.findMany({
                    where,
                    orderBy: { employeeCode: 'asc' },
                    take: LIST_MAX,
                    include: {
                        ...ROLE_NAMES,
                        department: { select: { id: true, code: true, name: true, status: true } },
                        extraDepartments: { where: { department: { status: 'use' } }, select: { department: { select: { id: true, code: true, name: true } } } }, // B25
                        authCredential: { select: { mustChangePassword: true } },
                        _count: { select: { cards: { where: { status: 'active' } } } },
                    },
                }),
            ]);
            const results = rows.map(({ roles, authCredential, _count, photoPath, extraDepartments, ...u }) => ({
                ...u, // photoPath stays server-side (B19 — /uploads is public)
                extraDepartments: extraDepartments.map((d) => d.department).sort((a, b) => a.code.localeCompare(b.code)),
                hasPhoto: !!photoPath,
                roles: roleNames({ roles }),
                hasPassword: !!authCredential,
                mustChangePassword: authCredential?.mustChangePassword ?? false,
                activeCards: _count.cards,
            }));
            return res.send({ total, results });
        } catch (e) {
            return fail(res, e);
        }
    },

    // body { employeeCode, name, departmentId, roles[], extraDepartmentIds?[] } → { id, tempPassword } (shown once)
    create: async (req, res) => {
        try {
            const input = validateUserInput(req.body, { create: true });
            if (!input.ok) throw new HttpError(400, input.message);
            const v = input.value;
            const extra = parseExtraDepartmentIds(req.body.extraDepartmentIds, v.departmentId);
            if (!extra.ok) throw new HttpError(400, extra.message);
            const extraIds = extra.value ?? [];
            const pw = await hashTemp();
            const created = await prisma.$transaction(async (tx) => {
                if (await tx.user.findFirst({ where: { employeeCode: v.employeeCode }, select: { id: true } })) throw new HttpError(400, DUPLICATE);
                await checkDepartment(tx, v.departmentId);
                await checkDepartments(tx, extraIds);
                const ids = await roleIds(tx, v.roles);
                const u = await tx.user.create({ data: { employeeCode: v.employeeCode, name: v.name, departmentId: v.departmentId, status: 'use' } });
                await tx.userRole.createMany({ data: ids.map((roleId) => ({ userId: u.id, roleId })) });
                await tx.authCredential.create({ data: { userId: u.id, passwordHash: pw.hash, mustChangePassword: true } });
                await setExtraDepartments(tx, u.id, extraIds);
                await logAudit(tx, { entityType: 'User', entityId: u.id, action: 'create', actorId: req.user.sub, after: { employeeCode: u.employeeCode, name: u.name, departmentId: u.departmentId, roles: v.roles.join(', '), ...(extraIds.length ? { extraDepartmentIds: idsText(extraIds) } : {}) } });
                return u;
            });
            return res.send({ message: 'success', result: { id: created.id, tempPassword: pw.plain } });
        } catch (e) {
            return fail(res, e);
        }
    },

    // body { id, name, departmentId, roles[], extraDepartmentIds?[], updatedAt? } — the employee code never
    // changes; extraDepartmentIds not sent = keep them (B25)
    update: async (req, res) => {
        try {
            const id = posInt(req.body.id);
            if (!id) throw new HttpError(400, NOT_FOUND);
            const input = validateUserInput(req.body, { create: false });
            if (!input.ok) throw new HttpError(400, input.message);
            const v = input.value;
            const extra = parseExtraDepartmentIds(req.body.extraDepartmentIds, v.departmentId);
            if (!extra.ok) throw new HttpError(400, extra.message);
            await prisma.$transaction(async (tx) => {
                await lockAdmins(tx);
                const t = await loadTarget(tx, id);
                const err = guardUserChange({ actorId: req.user.sub, target: { id: t.id, status: t.status, roles: t.roleList }, next: { roles: v.roles }, activeAdmins: await countActiveAdmins(tx) });
                if (err) throw new HttpError(400, err);
                await checkDepartment(tx, v.departmentId);
                if (extra.value) await checkDepartments(tx, extra.value);
                const ids = await roleIds(tx, v.roles);
                const upd = await tx.user.updateMany({ where: { id, ...(req.body.updatedAt ? { updatedAt: new Date(req.body.updatedAt) } : {}) }, data: { name: v.name, departmentId: v.departmentId } });
                if (upd.count === 0) throw new HttpError(409, STALE);
                const rolesChanged = !sameRoles(t.roleList, v.roles);
                if (rolesChanged) {
                    await tx.userRole.deleteMany({ where: { userId: id } });
                    await tx.userRole.createMany({ data: ids.map((roleId) => ({ userId: id, roleId })) });
                    await revokeSessions(tx, id); // new permissions at the next sign-in
                }
                const oldExtra = (await tx.userDepartment.findMany({ where: { userId: id }, select: { departmentId: true } })).map((d) => d.departmentId);
                const extraChanged = extra.value !== null && idsText(oldExtra) !== idsText(extra.value);
                if (extraChanged) await setExtraDepartments(tx, id, extra.value);
                await logAudit(tx, {
                    entityType: 'User', entityId: id, action: 'update', actorId: req.user.sub,
                    before: { name: t.name, departmentId: t.departmentId, roles: t.roleList.join(', '), ...(extraChanged ? { extraDepartmentIds: idsText(oldExtra) } : {}) },
                    after: { name: v.name, departmentId: v.departmentId, roles: [...v.roles].sort().join(', '), ...(extraChanged ? { extraDepartmentIds: idsText(extra.value) } : {}) },
                });
            });
            return res.send({ message: 'success' });
        } catch (e) {
            return fail(res, e);
        }
    },

    // body { id, status: 'use' | 'inactive' }
    setStatus: async (req, res) => {
        try {
            const id = posInt(req.body.id);
            const status = req.body.status;
            if (!id || !['use', 'inactive'].includes(status)) throw new HttpError(400, 'ข้อมูลไม่ถูกต้อง');
            await prisma.$transaction(async (tx) => {
                await lockAdmins(tx);
                const t = await loadTarget(tx, id);
                if (t.status === status) return;
                const err = guardUserChange({ actorId: req.user.sub, target: { id: t.id, status: t.status, roles: t.roleList }, next: { status }, activeAdmins: await countActiveAdmins(tx) });
                if (err) throw new HttpError(400, err);
                await tx.user.update({ where: { id }, data: { status } });
                if (status === 'inactive') await revokeSessions(tx, id);
                await logAudit(tx, { entityType: 'User', entityId: id, action: 'update', actorId: req.user.sub, changes: { status: { from: t.status, to: status } } });
            });
            return res.send({ message: 'success' });
        } catch (e) {
            return fail(res, e);
        }
    },

    // → { tempPassword } (shown once). Active users only; signs them out everywhere.
    resetPassword: async (req, res) => {
        try {
            const id = posInt(req.params.id);
            if (!id) throw new HttpError(404, NOT_FOUND);
            const pw = await hashTemp();
            await prisma.$transaction(async (tx) => {
                const t = await loadTarget(tx, id);
                if (t.status !== 'use') throw new HttpError(400, 'ผู้ใช้นี้ถูกปิดใช้งาน — เปิดใช้งานก่อน reset รหัสผ่าน');
                await tx.authCredential.upsert({
                    where: { userId: id },
                    create: { userId: id, passwordHash: pw.hash, mustChangePassword: true },
                    update: { passwordHash: pw.hash, mustChangePassword: true },
                });
                await revokeSessions(tx, id);
                // never the password itself
                await logAudit(tx, { entityType: 'User', entityId: id, action: 'update', actorId: req.user.sub, changes: { password: { from: null, to: 'reset (รหัสชั่วคราว)' } } });
            });
            return res.send({ message: 'success', result: { tempPassword: pw.plain } });
        } catch (e) {
            return fail(res, e);
        }
    },

    // ---- รูปพนักงาน (B19) ----------------------------------------------------------------------
    // PUT multipart field "photo" (exactly one). Replacing/removing never deletes the old file
    // (UUID names; retention rule = no auto-delete). Both return the new updatedAt so an open
    // edit form can keep its optimistic-lock token (the photo change bumps updatedAt).
    setPhoto: async (req, res) => {
        try {
            const id = posInt(req.params.id);
            if (!id) throw new HttpError(404, NOT_FOUND);
            const picked = pickPhotoFile(req.files?.photo);
            if (picked.error) throw new HttpError(400, picked.error);
            const t = await prisma.user.findUnique({ where: { id }, select: { id: true, employeeCode: true, photoPath: true } });
            if (!t) throw new HttpError(404, NOT_FOUND);
            let rel;
            try {
                rel = await savePhoto(picked.file.data, `users/${t.employeeCode.replace(/[^\w-]/g, '_')}`, { box: PHOTO_BOX }); // sharp → rejects non-images
            } catch {
                throw new HttpError(400, `อ่านรูป ${picked.file.name} ไม่ได้`);
            }
            const u = await prisma.$transaction(async (tx) => {
                const row = await tx.user.update({ where: { id }, data: { photoPath: rel }, select: { updatedAt: true } });
                await logAudit(tx, { entityType: 'User', entityId: id, action: 'update', actorId: req.user.sub, changes: { photo: { from: t.photoPath ? 'มีรูป' : null, to: 'อัปโหลดรูปใหม่' } } });
                return row;
            });
            return res.send({ message: 'success', result: { updatedAt: u.updatedAt } });
        } catch (e) {
            return fail(res, e);
        }
    },

    removePhoto: async (req, res) => {
        try {
            const id = posInt(req.params.id);
            if (!id) throw new HttpError(404, NOT_FOUND);
            const u = await prisma.$transaction(async (tx) => {
                const t = await tx.user.findUnique({ where: { id }, select: { photoPath: true, updatedAt: true } });
                if (!t) throw new HttpError(404, NOT_FOUND);
                if (!t.photoPath) return t; // already none — idempotent
                const row = await tx.user.update({ where: { id }, data: { photoPath: null }, select: { updatedAt: true } });
                await logAudit(tx, { entityType: 'User', entityId: id, action: 'update', actorId: req.user.sub, changes: { photo: { from: 'มีรูป', to: null } } });
                return row;
            });
            return res.send({ message: 'success', result: { updatedAt: u.updatedAt } });
        } catch (e) {
            return fail(res, e);
        }
    },

    // GET — any signed-in user (avatars appear wherever names do). 404 = no photo → initials.
    photo: async (req, res) => {
        try {
            const u = await prisma.user.findUnique({ where: { id: posInt(req.params.id) ?? 0 }, select: { photoPath: true } });
            if (!u?.photoPath) throw new HttpError(404, 'ไม่มีรูป');
            const headers = { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-cache' };
            const size = thumbSizeOf(req.query.size); // avatars ask for ?size=thumb
            if (size) return res.set(headers).send(await thumbnail(u.photoPath, size));
            return res.sendFile(getFullPath(u.photoPath), { headers });
        } catch (e) {
            return fail(res, e);
        }
    },
    // GET /api/user/import/template — the header row + one example row
    importTemplate: async (req, res) => {
        try {
            const departments = await prisma.department.findMany({ where: { status: 'use' }, select: { code: true, name: true } });
            return sendExcelWorkbook(res, 'นำเข้าผู้ใช้', templateSheets(departments));
        } catch (e) {
            return fail(res, e);
        }
    },

    // POST /api/user/import[?dryRun=1] (multipart "file") — preview, or create the 'new' rows. Bad rows
    // are reported and skipped (user 2026-11-30). Temp passwords come back once as an .xlsx (base64);
    // they are never stored or logged.
    importUsers: async (req, res) => {
        try {
            const file = req.files?.file;
            if (!file) throw new HttpError(400, 'กรุณาเลือกไฟล์ Excel');
            let raw;
            try {
                raw = await readExcelUploadRows(file);
            } catch {
                throw new HttpError(400, 'อ่านไฟล์ไม่ได้ (รองรับเฉพาะ .xlsx)');
            }
            const input = raw
                .map((v, i) => ({ row: i + 2, employeeCode: cellValue(v[1]), name: cellValue(v[2]), department: cellValue(v[3]), roles: cellValue(v[4]), cardNo: cellValue(v[5]) }))
                .filter((r) => [r.employeeCode, r.name, r.department, r.roles, r.cardNo].some((x) => x != null && String(x).trim() !== ''));
            if (!input.length) throw new HttpError(400, 'ไม่พบข้อมูลในไฟล์');
            if (input.length > IMPORT_MAX) throw new HttpError(400, `ไฟล์มี ${input.length} แถว เกิน ${IMPORT_MAX} แถว — กรุณาแบ่งไฟล์`);

            const rows = parseImportRows(input, await importContext(prisma));
            if (req.query.dryRun === '1') return res.send({ summary: importSummary(rows), rows });

            const roleRows = await prisma.role.findMany({ where: { status: 'use' }, select: { id: true, name: true } });
            const roleIdOf = (name) => {
                const role = roleRows.find((x) => x.name === name); // exact match in JS (SQL ignores case)
                if (!role) throw new RowError(`Role ${name} ถูกปิดใช้งาน`);
                return role.id;
            };
            const credentials = [];
            for (const r of rows.filter((x) => x.status === 'new')) {
                try {
                    credentials.push({ employeeCode: r.employeeCode, name: r.name, password: await createImported(r, req.user.sub, roleIdOf) });
                } catch (e) {
                    if (!(e instanceof RowError) && e?.code !== 'P2002') throw e;
                    r.status = 'error'; // P2002 = the code / card was taken in the same instant
                    r.message = e instanceof RowError ? e.message : 'รหัสพนักงานหรือเลขบัตรเพิ่งถูกใช้ — ไม่ได้นำเข้า';
                }
            }
            const passwordFile = credentials.length ? await workbookBase64([{ name: 'รหัสชั่วคราว', columns: PASSWORD_COLUMNS, rows: credentials }]) : null;
            return res.send({ summary: importSummary(rows), rows, passwordFile });
        } catch (e) {
            return fail(res, e);
        }
    },
};
