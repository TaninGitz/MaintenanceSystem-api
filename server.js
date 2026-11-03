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
const exampleController = require('./controllers/ExampleController');
const auditLogController = require('./controllers/AuditLogController');

const app = express();
const PORT = process.env.PORT || 3000;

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

// ---- ExampleController (reference master-data resource) ---------------------
// Mount pattern: authGuard first, then requirePermission('<resource>.manage').
// Read endpoints often need only authGuard; mutations need the permission.
app.get('/api/example/list', authGuard, (req, res) => exampleController.list(req, res));
app.post('/api/example/create', authGuard, requirePermission('example.manage'), (req, res) => exampleController.create(req, res));
app.put('/api/example/update', authGuard, requirePermission('example.manage'), (req, res) => exampleController.update(req, res));
app.delete('/api/example/remove/:id', authGuard, requirePermission('example.manage'), (req, res) => exampleController.remove(req, res));
app.post('/api/example/claim/:id', authGuard, requirePermission('example.manage'), (req, res) => exampleController.claim(req, res));
app.get('/api/example/export', authGuard, requirePermission('example.manage'), (req, res) => exampleController.exportExcel(req, res));
app.post('/api/example/import', authGuard, requirePermission('example.manage'), (req, res) => exampleController.importExcel(req, res));

// ---- AuditLogController (generic audit trail — see utils/auditLog.js) --------
// requireAnyPermission demo: allow either the dedicated audit.view or a manage role to read
// the log. Tighten to requirePermission('audit.view') alone if you want it audit-only.
app.get('/api/audit-log/list', authGuard, requireAnyPermission('audit.view', 'role.manage'), (req, res) => auditLogController.list(req, res));

app.listen(PORT, () => {
    console.log(`API Server Running on port ${PORT} ...`);
});
