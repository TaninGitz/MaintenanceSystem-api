const rateLimit = require('express-rate-limit');

// Throttle login attempts to slow credential-stuffing. Mount only on auth entry points.
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'ลองเข้าสู่ระบบผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่' },
});

module.exports = { loginLimiter };
