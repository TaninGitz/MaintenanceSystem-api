// RFID card number as the USB keyboard-wedge reader sends it: exactly 10 ASCII digits,
// leading zeros significant (tested with the real reader — History "B2b prep"). Anything
// else (HR export that lost the leading 0, W26 "101,02189" form) is not a card number;
// converting those belongs in the B12 Excel import, not here.
const CARD_NO = /^[0-9]{10}$/;

function normalizeCardNo(value) {
    if (typeof value !== 'string') return null;
    const v = value.trim();
    return CARD_NO.test(v) ? v : null;
}

module.exports = { normalizeCardNo };
