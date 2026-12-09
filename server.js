require('dotenv').config();

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const fileUpload = require('express-fileupload');

const authGuard = require('./middlewares/authGuard');
const requirePermission = require('./middlewares/requirePermission');
const requireAnyPermission = require('./middlewares/requireAnyPermission');
const { loginLimiter, cardLoginLimiter } = require('./middlewares/rateLimiter');
const { UPLOAD_ROOT } = require('./utils/storageProvider');

const authController = require('./controllers/AuthController');
const departmentController = require('./controllers/DepartmentController');
const userController = require('./controllers/UserController');
const cardController = require('./controllers/CardController');
const lineController = require('./controllers/LineController');
const machineController = require('./controllers/MachineController');
const layoutController = require('./controllers/LayoutController'); // B34
const machineModelController = require('./controllers/MachineModelController');
const componentTypeController = require('./controllers/ComponentTypeController');
const failureCodeController = require('./controllers/FailureCodeController');
const calendarController = require('./controllers/CalendarController');
const repairController = require('./controllers/RepairController');
const notificationController = require('./controllers/NotificationController');
const reportController = require('./controllers/ReportController');
const repairJobs = require('./jobs/repairJobs');
const componentController = require('./controllers/ComponentController');
const auditLogController = require('./controllers/AuditLogController');
const settingController = require('./controllers/SettingController');
const sparePartController = require('./controllers/SparePartController');

const app = express();
const PORT = process.env.PORT || 3000;

// B23 — only when started through prisma/guide-env.js (guide copy DB): tell guide-capture/scenario.mjs
// which DB this is, so it never writes undeletable repairs into the dev DB. Unset everywhere else.
if (process.env.GUIDE_DB) {
    app.use((req, res, next) => {
        res.set('X-Guide-DB', process.env.GUIDE_DB);
        next();
    });
}

// credentials:true + a specific origin is REQUIRED for the httpOnly refresh cookie to
// be sent/accepted cross-origin (frontend on :4200, api on :3000).
app.use(cors({ origin: process.env.FRONTEND_ORIGIN, credentials: true }));
app.use(cookieParser());
app.use(fileUpload());
app.use(express.json()); // Express 5 has body parsing built in — no body-parser dep
app.use(express.urlencoded({ extended: false }));

// Static file serving for uploaded evidence (stored outside the repo under UPLOAD_ROOT).
app.use('/uploads', express.static(UPLOAD_ROOT));

// Liveness probe — handy for verifying the server booted without needing the DB.
app.get('/api/health', (req, res) => res.send({ status: 'ok' }));

// ---- AuthController ---------------------------------------------------------
app.post('/api/auth/login', loginLimiter, (req, res) => authController.login(req, res));
app.post('/api/auth/card-login', cardLoginLimiter, (req, res) => authController.cardLogin(req, res));
app.post('/api/auth/refresh', (req, res) => authController.refresh(req, res));
app.post('/api/auth/logout', (req, res) => authController.logout(req, res));
app.post('/api/auth/change-password', authGuard, (req, res) => authController.changePassword(req, res));

// ---- ผู้ใช้ (B12a) — user.manage (ADMIN) for everything; rules in utils/userInput -------------
app.get('/api/user/list', authGuard, requirePermission('user.manage'), (req, res) => userController.list(req, res));
app.get('/api/user/import/template', authGuard, requirePermission('user.manage'), (req, res) => userController.importTemplate(req, res));
app.post('/api/user/import', authGuard, requirePermission('user.manage'), (req, res) => userController.importUsers(req, res)); // B12c ?dryRun=1 = preview
app.post('/api/user/create', authGuard, requirePermission('user.manage'), (req, res) => userController.create(req, res));
app.put('/api/user/update', authGuard, requirePermission('user.manage'), (req, res) => userController.update(req, res));
app.put('/api/user/status', authGuard, requirePermission('user.manage'), (req, res) => userController.setStatus(req, res));
app.post('/api/user/:id/reset-password', authGuard, requirePermission('user.manage'), (req, res) => userController.resetPassword(req, res));
// B19 รูปพนักงาน — change: user.manage · read: any signed-in user (never via /uploads: path stays server-side)
app.put('/api/user/:id/photo', authGuard, requirePermission('user.manage'), (req, res) => userController.setPhoto(req, res));
app.delete('/api/user/:id/photo', authGuard, requirePermission('user.manage'), (req, res) => userController.removePhoto(req, res));
app.get('/api/user/:id/photo', authGuard, (req, res) => userController.photo(req, res));
// B12b — cards + login history (user.manage); rules in utils/cardAdmin
app.get('/api/user/:id/cards', authGuard, requirePermission('user.manage'), (req, res) => cardController.list(req, res));
app.post('/api/user/:id/cards', authGuard, requirePermission('user.manage'), (req, res) => cardController.bind(req, res));
app.put('/api/card/:id/revoke', authGuard, requirePermission('user.manage'), (req, res) => cardController.revoke(req, res));
app.get('/api/login-log', authGuard, requirePermission('user.manage'), (req, res) => cardController.loginLog(req, res));

// ---- Master: แผนก / ไลน์ (B3) ---------------------------------------------------
// Mount pattern: authGuard first, then requirePermission('<resource>.manage').
// Reads need only authGuard (dropdowns/filters everywhere); writes need the permission.
app.get('/api/department/list', authGuard, (req, res) => departmentController.list(req, res));
app.post('/api/department/create', authGuard, requirePermission('user.manage'), (req, res) => departmentController.create(req, res));
app.put('/api/department/update', authGuard, requirePermission('user.manage'), (req, res) => departmentController.update(req, res));
app.delete('/api/department/remove/:id', authGuard, requirePermission('user.manage'), (req, res) => departmentController.remove(req, res));

app.get('/api/line/list', authGuard, (req, res) => lineController.list(req, res));
app.post('/api/line/create', authGuard, requirePermission('master.manage'), (req, res) => lineController.create(req, res));
app.put('/api/line/update', authGuard, requirePermission('master.manage'), (req, res) => lineController.update(req, res));
app.delete('/api/line/remove/:id', authGuard, requirePermission('master.manage'), (req, res) => lineController.remove(req, res));

// ---- Master: เครื่องจักร (B4a) — no delete, only deactivate ---------------------
// ---- รุ่นเครื่อง (B14a) — read = signed in, write = master.manage ----
app.get('/api/machine-model/list', authGuard, (req, res) => machineModelController.list(req, res));
app.post('/api/machine-model/create', authGuard, requirePermission('master.manage'), (req, res) => machineModelController.create(req, res));
app.put('/api/machine-model/update', authGuard, requirePermission('master.manage'), (req, res) => machineModelController.update(req, res));
app.put('/api/machine-model/status', authGuard, requirePermission('master.manage'), (req, res) => machineModelController.setStatus(req, res));
app.get('/api/machine/list', authGuard, (req, res) => machineController.list(req, res));
app.get('/api/machine/by-code/:code', authGuard, (req, res) => machineController.byCode(req, res));
app.post('/api/machine/create', authGuard, requirePermission('master.manage'), (req, res) => machineController.create(req, res));
app.put('/api/machine/update', authGuard, requirePermission('master.manage'), (req, res) => machineController.update(req, res));
app.put('/api/machine/status', authGuard, requirePermission('master.manage'), (req, res) => machineController.setStatus(req, res));
app.put('/api/machine/status-reason', authGuard, requirePermission('master.manage'), (req, res) => machineController.setStatusReason(req, res));
app.get('/api/machine/export', authGuard, requirePermission('master.manage'), (req, res) => machineController.export(req, res)); // B39
app.post('/api/machine/import', authGuard, requirePermission('master.manage'), (req, res) => machineController.import(req, res)); // B39 ?dryRun=1 = preview
app.get('/api/machine/:id/status-logs', authGuard, requirePermission('master.manage'), (req, res) => machineController.statusLogs(req, res));
app.get('/api/layout', authGuard, (req, res) => layoutController.get(req, res)); // B34 ผังโรงงาน — any signed-in user
app.put('/api/layout', authGuard, requirePermission('master.manage'), (req, res) => layoutController.save(req, res));
app.get('/api/layout/versions', authGuard, requirePermission('master.manage'), (req, res) => layoutController.versions(req, res)); // B34 ประวัติผัง
app.get('/api/layout/versions/:version', authGuard, requirePermission('master.manage'), (req, res) => layoutController.version(req, res));
app.post('/api/layout/restore', authGuard, requirePermission('master.manage'), (req, res) => layoutController.restore(req, res));

// ---- Master: ประเภท Component + Component tree (B4b) ------------------------------
app.get('/api/component-type/list', authGuard, (req, res) => componentTypeController.list(req, res));
app.post('/api/component-type/create', authGuard, requirePermission('master.manage'), (req, res) => componentTypeController.create(req, res));
app.put('/api/component-type/update', authGuard, requirePermission('master.manage'), (req, res) => componentTypeController.update(req, res));
app.delete('/api/component-type/remove/:id', authGuard, requirePermission('master.manage'), (req, res) => componentTypeController.remove(req, res));

app.get('/api/component/list', authGuard, (req, res) => componentController.list(req, res));
app.post('/api/component/create', authGuard, requirePermission('master.manage'), (req, res) => componentController.create(req, res));
app.put('/api/component/update', authGuard, requirePermission('master.manage'), (req, res) => componentController.update(req, res));
app.put('/api/component/status', authGuard, requirePermission('master.manage'), (req, res) => componentController.setStatus(req, res));
app.post('/api/component/copy', authGuard, requirePermission('master.manage'), (req, res) => componentController.copy(req, res));

// ---- แม่แบบ Component ต่อรุ่น (B14b) — same tree handlers, owner = model ----
app.get('/api/model-template/list', authGuard, (req, res) => componentController.template.list(req, res));
app.post('/api/model-template/create', authGuard, requirePermission('master.manage'), (req, res) => componentController.template.create(req, res));
app.put('/api/model-template/update', authGuard, requirePermission('master.manage'), (req, res) => componentController.template.update(req, res));
app.put('/api/model-template/status', authGuard, requirePermission('master.manage'), (req, res) => componentController.template.setStatus(req, res));
app.post('/api/model-template/from-machine', authGuard, requirePermission('master.manage'), (req, res) => componentController.template.fromMachine(req, res));
app.get('/api/model-template/export', authGuard, requirePermission('master.manage'), (req, res) => componentController.template.export(req, res)); // B40
app.post('/api/model-template/import', authGuard, requirePermission('master.manage'), (req, res) => componentController.template.import(req, res)); // B40 ?dryRun=1 = preview

// ---- Master: Failure code (B4c) — no delete, only deactivate ----------------------
app.get('/api/failure-code/list', authGuard, (req, res) => failureCodeController.list(req, res));
app.post('/api/failure-code/create', authGuard, requirePermission('master.manage'), (req, res) => failureCodeController.create(req, res));
app.put('/api/failure-code/update', authGuard, requirePermission('master.manage'), (req, res) => failureCodeController.update(req, res));
app.put('/api/failure-code/status', authGuard, requirePermission('master.manage'), (req, res) => failureCodeController.setStatus(req, res));
app.get('/api/failure-code/export', authGuard, requirePermission('master.manage'), (req, res) => failureCodeController.export(req, res)); // B38
app.post('/api/failure-code/import', authGuard, requirePermission('master.manage'), (req, res) => failureCodeController.import(req, res)); // B38 ?dryRun=1 = preview

// ---- อะไหล่ (B13a, spec §5.3) — read = signed in (repair forms), write / import / export = master.manage ----
app.get('/api/spare-part/list', authGuard, (req, res) => sparePartController.list(req, res));
app.get('/api/spare-part/export', authGuard, requirePermission('master.manage'), (req, res) => sparePartController.export(req, res));
app.post('/api/spare-part/import', authGuard, requirePermission('master.manage'), (req, res) => sparePartController.import(req, res)); // ?dryRun=1 = preview
app.post('/api/spare-part/create', authGuard, requirePermission('master.manage'), (req, res) => sparePartController.create(req, res));
app.put('/api/spare-part/update', authGuard, requirePermission('master.manage'), (req, res) => sparePartController.update(req, res));
app.put('/api/spare-part/status', authGuard, requirePermission('master.manage'), (req, res) => sparePartController.setStatus(req, res));

// ---- ปฏิทินวันทำงาน (B5) — read: any signed-in user · write: calendar.company (ADMIN) ----
app.get('/api/calendar/month', authGuard, (req, res) => calendarController.month(req, res));
app.get('/api/calendar/weekly', authGuard, (req, res) => calendarController.weeklyList(req, res));
app.put('/api/calendar/weekly', authGuard, requirePermission('calendar.company'), (req, res) => calendarController.weeklySave(req, res));
app.delete('/api/calendar/weekly/:id', authGuard, requirePermission('calendar.company'), (req, res) => calendarController.weeklyRemove(req, res));
app.post('/api/calendar/weekly/copy', authGuard, requirePermission('calendar.company'), (req, res) => calendarController.weeklyCopy(req, res));
app.get('/api/calendar/holiday', authGuard, (req, res) => calendarController.holidayList(req, res));
app.get('/api/calendar/holiday/export', authGuard, (req, res) => calendarController.holidayExport(req, res));
app.post('/api/calendar/holiday/import', authGuard, requirePermission('calendar.company'), (req, res) => calendarController.holidayImport(req, res));
app.post('/api/calendar/holiday', authGuard, requirePermission('calendar.company'), (req, res) => calendarController.holidayCreate(req, res));
app.put('/api/calendar/holiday', authGuard, requirePermission('calendar.company'), (req, res) => calendarController.holidayUpdate(req, res));
app.delete('/api/calendar/holiday/:id', authGuard, requirePermission('calendar.company'), (req, res) => calendarController.holidayRemove(req, res));
// B5b line exceptions — calendar.line (SUP + ADMIN); past days = ADMIN (workCalendar.canEditLineDay)
app.put('/api/calendar/line-exception', authGuard, requirePermission('calendar.line'), (req, res) => calendarController.lineExceptionSave(req, res));
app.delete('/api/calendar/line-exception', authGuard, requirePermission('calendar.line'), (req, res) => calendarController.lineExceptionRemove(req, res));

// ---- ใบแจ้งซ่อม (B6) — per-action rules in utils/repairFlow.allowedActions (checked in the
// controller, so routes only need authGuard; create needs repair.create) ---------------------
app.get('/api/repair/list', authGuard, (req, res) => repairController.list(req, res));
app.get('/api/repair/export', authGuard, (req, res) => repairController.export(req, res)); // same scope + filters as list
app.get('/api/repair/:id/export', authGuard, (req, res) => repairController.exportOne(req, res)); // B26 one request .xlsx — same visibility as the detail
app.get('/api/repair/queue', authGuard, requirePermission('repair.work'), (req, res) => repairController.queue(req, res));
app.get('/api/repair/board', authGuard, requirePermission('repair.assign'), (req, res) => repairController.board(req, res));
app.get('/api/repair/line-board', authGuard, (req, res) => repairController.lineBoard(req, res)); // scope checked inside (view.dept / view.all)
// picker for assign (leader) and addHelper (the primary technician too — B7)
app.get('/api/repair/technicians', authGuard, requireAnyPermission('repair.assign', 'repair.work'),(req, res) => repairController.technicians(req, res));
app.get('/api/repair/attachment/:id', authGuard, (req, res) => repairController.attachment(req, res));
app.post('/api/repair/create', authGuard, requirePermission('repair.create'), (req, res) => repairController.create(req, res));
app.get('/api/repair/:id', authGuard, (req, res) => repairController.get(req, res));
app.post('/api/repair/:id/action', authGuard, (req, res) => repairController.action(req, res));
app.post('/api/repair/:id/attachment', authGuard, (req, res) => repairController.upload(req, res));
app.put('/api/repair/:id/work-log/:logId', authGuard, requirePermission('repair.assign'), (req, res) => repairController.editWorkLog(req, res)); // B7c shorten end time

// ---- รายงาน / KPI (B11) — scope (all / own department) is applied inside utils/repairReport.reportFilter
app.get('/api/report/summary', authGuard, requireAnyPermission('report.view.dept', 'report.view.all'), (req, res) => reportController.summary(req, res));
app.get('/api/report/export', authGuard, requireAnyPermission('report.view.dept', 'report.view.all'), (req, res) => reportController.export(req, res));

// ---- AuditLogController (generic audit trail — see utils/auditLog.js) --------
// requireAnyPermission demo: allow either the dedicated audit.view or a manage role to read
// the log. Tighten to requirePermission('audit.view') alone if you want it audit-only.
app.get('/api/audit-log/list', authGuard, requireAnyPermission('audit.view', 'role.manage'), (req, res) => auditLogController.list(req, res));

// ---- ค่าระบบ (B12d) — setting.manage (ADMIN); /public = values every screen may show ----
app.get('/api/setting/public', authGuard, (req, res) => settingController.publicValues(req, res));
app.get('/api/setting', authGuard, requirePermission('setting.manage'), (req, res) => settingController.list(req, res));
app.put('/api/setting', authGuard, requirePermission('setting.manage'), (req, res) => settingController.save(req, res));

// ---- แจ้งเตือน (B10, spec §9) — own rows only; the front polls every 15 s ----
app.get('/api/notification/poll', authGuard, (req, res) => notificationController.poll(req, res));
app.post('/api/notification/read', authGuard, (req, res) => notificationController.read(req, res));

app.listen(PORT, () => {
    console.log(`API Server Running on port ${PORT} ...`);
    // escalation / confirm reminder / auto-close every minute (B10). JOBS_DISABLED=1 to switch off
    // (e.g. a second API instance, or tests that drive repairJobs.tick() themselves).
    if (process.env.JOBS_DISABLED !== '1') repairJobs.start();
});
