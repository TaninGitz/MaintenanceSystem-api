const prisma = require('./prismaClient');

// Single write path for LoginLog (spec §4.2: who, how, IP / machine, success, why not).
// Never throws — a broken log write must not turn a good login into a 500, nor change
// the response of a failed one. `identifier` is what was typed/tapped (employee code or
// card number), cut to the column size.
async function recordLogin(req, { userId = null, method, identifier, success, failReason = null }) {
    try {
        await prisma.loginLog.create({
            data: {
                userId,
                method,
                identifier: String(identifier ?? '').slice(0, 50),
                success,
                failReason,
                ip: (req.ip ?? '').slice(0, 64) || null,
                userAgent: (req.get('user-agent') ?? '').slice(0, 400) || null,
            },
        });
    } catch (e) {
        console.error('LoginLog write failed:', e.message);
    }
}

module.exports = { recordLogin };
