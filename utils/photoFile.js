// B19 — check the one photo sent to PUT /api/user/:id/photo (pure; Jest: __tests__/photoFile.test.js).
// `raw` = req.files.<field> from express-fileupload: one object, or an array when the field repeats.
// Only a cheap first gate — sharp re-encodes the image and rejects anything that isn't really one.
const MAX_PHOTO_BYTES = 15 * 1024 * 1024; // same limit as repair photos

function pickPhotoFile(raw) {
    const files = raw ? (Array.isArray(raw) ? raw : [raw]) : [];
    if (!files.length) return { error: 'กรุณาเลือกรูป' };
    if (files.length > 1) return { error: 'เลือกได้รูปเดียว' };
    const [file] = files;
    if (!/^image\//.test(file.mimetype ?? '') || file.size > MAX_PHOTO_BYTES) return { error: 'รองรับเฉพาะไฟล์รูป ขนาดไม่เกิน 15 MB' };
    return { file };
}

// Avatar thumbnail (user 2026-12-04: the 512 px photo looked jagged shrunk to a 38 px circle by the
// browser). ?size=thumb → a THUMB_PX square made by sharp; anything else → the stored photo.
const THUMB_PX = 192; // largest avatar 80 px × 2.4 (retina)
const thumbSizeOf = (raw) => (raw === 'thumb' ? THUMB_PX : null);

module.exports = { pickPhotoFile, MAX_PHOTO_BYTES, thumbSizeOf, THUMB_PX };
