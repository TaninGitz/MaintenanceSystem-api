// Parts on a repair request (B13b, spec §6.4 used parts, §6.2 parts waited for on ON_HOLD). Pure.
// Decisions (user 2026-11-30): optional · a line is a master part (id) or "อื่นๆ" (name + unit) ·
// qty required (> 0, ≤ 2 decimals) for used AND waiting parts · every hold round is kept (tied to
// its status log row); the done form starts from all rounds merged (mergeLines).
const PART_LINES_MAX = 30;
const QTY_MAX = 99999999.99; // Decimal(10,2)
const NAME_MAX = 100;
const UNIT_MAX = 20;

const text = (v) => (v == null ? '' : String(v).trim());
const posInt = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);

function parseQty(raw) {
    if (typeof raw !== 'number' && typeof raw !== 'string') return null;
    const s = String(raw).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    const n = Number(s);
    return n > 0 && n <= QTY_MAX ? n : null;
}

const keyOf = (l) => (l.sparePartId ? `id:${l.sparePartId}` : `other:${l.partOther.toLowerCase()}|${l.unitOther.toLowerCase()}`);

// raw [{ sparePartId?, partOther?, unitOther?, qty }] → { ok, lines } | { ok:false, message }
function validatePartLines(raw) {
    if (raw == null) return { ok: true, lines: [] };
    if (!Array.isArray(raw)) return { ok: false, message: 'รายการอะไหล่ไม่ถูกต้อง' };
    if (raw.length > PART_LINES_MAX) return { ok: false, message: `อะไหล่ได้ไม่เกิน ${PART_LINES_MAX} รายการ` };
    const lines = [];
    const seen = new Set();
    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        const at = ` (รายการที่ ${i + 1})`;
        if (!item || typeof item !== 'object') return { ok: false, message: 'รายการอะไหล่ไม่ถูกต้อง' };
        let line;
        const sparePartId = posInt(item.sparePartId);
        if (sparePartId) line = { sparePartId, partOther: null, unitOther: null };
        else {
            const partOther = text(item.partOther);
            const unitOther = text(item.unitOther);
            if (!partOther) return { ok: false, message: 'กรุณาเลือกอะไหล่ หรือระบุชื่อ' + at };
            if (partOther.length > NAME_MAX) return { ok: false, message: `ชื่ออะไหล่ต้องไม่เกิน ${NAME_MAX} ตัวอักษร` + at };
            if (!unitOther) return { ok: false, message: 'กรุณาระบุหน่วย' + at };
            if (unitOther.length > UNIT_MAX) return { ok: false, message: `หน่วยต้องไม่เกิน ${UNIT_MAX} ตัวอักษร` + at };
            line = { sparePartId: null, partOther, unitOther };
        }
        const qty = parseQty(item.qty);
        if (qty === null) return { ok: false, message: 'จำนวนต้องมากกว่า 0 และทศนิยมไม่เกิน 2 ตำแหน่ง' + at };
        const k = keyOf(line);
        if (seen.has(k)) return { ok: false, message: 'อะไหล่ซ้ำ' + at };
        seen.add(k);
        lines.push({ ...line, qty });
    }
    return { ok: true, lines };
}

// allowedIds = active parts + parts already on this request (an edit may keep one deactivated since)
function unknownPartError(lines, allowedIds) {
    const i = lines.findIndex((l) => l.sparePartId && !allowedIds.has(l.sparePartId));
    return i < 0 ? null : `ไม่พบอะไหล่ หรือถูกปิดใช้งาน (รายการที่ ${i + 1})`;
}

// Same part across rows → one line with the summed qty (first-seen order).
function mergeLines(lines) {
    const out = new Map();
    for (const l of lines) {
        const k = keyOf(l);
        const cur = out.get(k);
        if (cur) cur.qty = Math.round((cur.qty + Number(l.qty)) * 100) / 100;
        else out.set(k, { sparePartId: l.sparePartId ?? null, partOther: l.partOther ?? null, unitOther: l.unitOther ?? null, qty: Number(l.qty) });
    }
    return [...out.values()];
}

const qtyText = (q) => String(Number(q));

// lines with sparePart { code, name, unit } loaded (or partOther / unitOther) → one readable line
function partsText(lines) {
    return lines
        .map((l) => (l.sparePart ? `${l.sparePart.code} ${l.sparePart.name} ×${qtyText(l.qty)} ${l.sparePart.unit}` : `${l.partOther} (อื่นๆ) ×${qtyText(l.qty)} ${l.unitOther}`))
        .join(', ');
}

module.exports = { PART_LINES_MAX, validatePartLines, unknownPartError, mergeLines, partsText };
