const rateLimit = require('express-rate-limit');

// Throttle login attempts to slow credential-stuffing. Mount only on the PASSWORD login
// (card login is not limited — ARCHITECTURE §2). Only failed attempts count: shared line
// PCs see many good logins per IP at shift change and must not get blocked.
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'ลองเข้าสู่ระบบผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่' },
});

module.exports = { loginLimiter };
