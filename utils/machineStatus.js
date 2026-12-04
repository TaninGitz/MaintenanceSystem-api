// B32 (user 2026-12-04): why a machine was deactivated. Every deactivate/activate is a row in
// machine_status_logs; the reason a machine is off *now* is its latest row, if that's a DEACTIVATE.
// Categories are fixed here (no master screen) — front mirrors the labels in shared/machine.ts.
const DEACTIVATE_REASONS = {
    RETIRED: 'ปลดระวาง / ขาย / ทิ้ง',
    MAJOR_REPAIR: 'ชำรุด รอซ่อมใหญ่',
    RELOCATED: 'ย้ายออก / โอนไปที่อื่น',
    IDLE: 'หยุดใช้ชั่วคราว',
    OTHER: 'อื่นๆ',
};
const REASON_TEXT_MAX = 200;

// body { reasonCode, reasonText? } → { ok, value: { reasonCode, reasonText|null } } | { ok: false, message }
function validateDeactivateReason(body) {
    const code = body?.reasonCode;
    if (typeof code !== 'string' || !Object.hasOwn(DEACTIVATE_REASONS, code)) {
        return { ok: false, message: 'กรุณาเลือกเหตุผลที่ปิดใช้งาน' };
    }
    const raw = body.reasonText ?? '';
    if (typeof raw !== 'string') return { ok: false, message: 'รายละเอียดไม่ถูกต้อง' };
    const text = raw.trim();
    if (text.length > REASON_TEXT_MAX) return { ok: false, message: `รายละเอียดยาวเกิน ${REASON_TEXT_MAX} ตัวอักษร` };
    if (code === 'OTHER' && !text) return { ok: false, message: 'เลือก "อื่นๆ" ต้องใส่รายละเอียด' };
    return { ok: true, value: { reasonCode: code, reasonText: text || null } };
}

// Latest row (createdAt, then id) — returned only when it is a DEACTIVATE.
function currentDeactivation(logs) {
    if (!logs?.length) return null;
    const latest = logs.reduce((a, b) => {
        const d = new Date(b.createdAt) - new Date(a.createdAt);
        return d > 0 || (d === 0 && b.id > a.id) ? b : a;
    });
    return latest.action === 'DEACTIVATE' ? latest : null;
}

module.exports = { DEACTIVATE_REASONS, REASON_TEXT_MAX, validateDeactivateReason, currentDeactivation };
