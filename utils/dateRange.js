const { dayStartUtc } = require('./workCalendar');

// Date-range filter ('YYYY-MM-DD' from the UI) as whole Asia/Bangkok calendar days:
// { gte: local 00:00 of `from`, lt: local 00:00 of the day after `to` }. The old
// `new Date(to)` meant UTC midnight — "today..today" matched nothing and 00:00–07:00 local
// fell outside `from`. Spread `value` into a Prisma DateTime filter; null = no filter.
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDay(s) {
    const m = ISO.exec(s);
    if (!m) return false;
    const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3];
}

function bangkokDayRange(from, to) {
    const f = from || null;
    const t = to || null;
    if ((f && !validDay(f)) || (t && !validDay(t))) return { ok: false, message: 'วันที่ไม่ถูกต้อง' };
    if (f && t && f > t) return { ok: false, message: 'วันที่เริ่มต้องไม่เกินวันที่สิ้นสุด' };
    if (!f && !t) return { ok: true, value: null };
    return {
        ok: true,
        value: {
            ...(f ? { gte: new Date(dayStartUtc(f)) } : {}),
            ...(t ? { lt: new Date(dayStartUtc(t) + 24 * 3600 * 1000) } : {}),
        },
    };
}

module.exports = { bangkokDayRange };
