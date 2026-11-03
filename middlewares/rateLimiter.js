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

// Card numbers are printed on the card and the endpoint can be called without a reader,
// so guessing is throttled too — again failed taps only (unknown/revoked/invalid), looser
// than password because a shift change can produce a few mistaken taps per line PC.
const cardLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'แตะบัตรที่ไม่รู้จักหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่' },
});

module.exports = { loginLimiter, cardLoginLimiter };
