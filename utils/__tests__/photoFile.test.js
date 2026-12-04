const { pickPhotoFile, MAX_PHOTO_BYTES } = require('../photoFile');

// express-fileupload gives req.files.<field> as one object, or an array when the field repeats.
const file = (over = {}) => ({ name: 'me.jpg', mimetype: 'image/jpeg', size: 200 * 1024, data: Buffer.from('x'), ...over });

describe('pickPhotoFile (B19 — one profile photo per upload)', () => {
    it('returns the file when it is a single image within the size limit', () => {
        const f = file();
        expect(pickPhotoFile(f)).toEqual({ file: f });
    });

    it('accepts any image/* type (sharp re-encodes; it rejects real non-images later)', () => {
        expect(pickPhotoFile(file({ mimetype: 'image/png' })).file).toBeTruthy();
        expect(pickPhotoFile(file({ mimetype: 'image/webp' })).file).toBeTruthy();
    });

    it('asks for a file when none was sent', () => {
        expect(pickPhotoFile(undefined)).toEqual({ error: 'กรุณาเลือกรูป' });
        expect(pickPhotoFile(null)).toEqual({ error: 'กรุณาเลือกรูป' });
        expect(pickPhotoFile([])).toEqual({ error: 'กรุณาเลือกรูป' });
    });

    it('rejects more than one file', () => {
        expect(pickPhotoFile([file(), file()])).toEqual({ error: 'เลือกได้รูปเดียว' });
    });

    it('takes the only element of a one-item array', () => {
        const f = file();
        expect(pickPhotoFile([f])).toEqual({ file: f });
    });

    it('rejects non-image mimetypes', () => {
        expect(pickPhotoFile(file({ mimetype: 'application/pdf' })).error).toMatch(/เฉพาะไฟล์รูป/);
        expect(pickPhotoFile(file({ mimetype: undefined })).error).toMatch(/เฉพาะไฟล์รูป/);
    });

    it('limit is inclusive: exactly MAX passes, one byte over fails', () => {
        expect(MAX_PHOTO_BYTES).toBe(15 * 1024 * 1024);
        expect(pickPhotoFile(file({ size: MAX_PHOTO_BYTES })).file).toBeTruthy();
        expect(pickPhotoFile(file({ size: MAX_PHOTO_BYTES + 1 })).error).toMatch(/15 MB/);
    });
});

describe('thumbSizeOf (GET /api/user/:id/photo?size=thumb — avatar thumbnail)', () => {
    const { thumbSizeOf, THUMB_PX } = require('../photoFile');

    test('size=thumb → the square thumbnail size', () => {
        expect(thumbSizeOf('thumb')).toBe(THUMB_PX);
        expect(THUMB_PX).toBe(192); // largest avatar 80 px × 2.4 (retina)
    });

    test('no size / anything else → null (the stored photo as is)', () => {
        expect(thumbSizeOf(undefined)).toBeNull();
        expect(thumbSizeOf('')).toBeNull();
        expect(thumbSizeOf('9999')).toBeNull();
        expect(thumbSizeOf(['thumb', 'thumb'])).toBeNull(); // repeated query param
    });
});
