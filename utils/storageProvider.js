const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');

// Uploads live OUTSIDE the repo (long-term evidence retention — may need to survive
// 20+ years and code redeploys). Configure via UPLOAD_ROOT env var. Lock this folder
// against accidental deletion in .claude/settings.json (see GUIDE).
const UPLOAD_ROOT = path.resolve(__dirname, '..', process.env.UPLOAD_ROOT || '../maintenance-system-uploads');

/**
 * Resize + compress an image with sharp and save under UPLOAD_ROOT/subDir.
 * Returns the RELATIVE path (forward-slashed) to store in the DB — never the full
 * disk path, so moving UPLOAD_ROOT later doesn't break stored references.
 * `box` (B19 profile photos): fit inside box×box instead of the default 1280 width.
 */
async function savePhoto(buffer, subDir, { box } = {}) {
    const dir = path.join(UPLOAD_ROOT, subDir);
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${crypto.randomUUID()}.jpg`;
    await sharp(buffer)
        .resize(box ? { width: box, height: box, fit: 'inside', withoutEnlargement: true } : { width: 1280, withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toFile(path.join(dir, filename));
    return path.join(subDir, filename).replace(/\\/g, '/');
}

/** Resolve a stored relative path back to an absolute disk path (for reads/streaming). */
function getFullPath(relativePath) {
    return path.join(UPLOAD_ROOT, relativePath);
}

/** A size×size JPEG of a stored photo, cropped from the top (ID photos: the face is in the upper part). */
function thumbnail(relativePath, size) {
    return sharp(getFullPath(relativePath)).resize(size, size, { fit: 'cover', position: 'top' }).jpeg({ quality: 85 }).toBuffer();
}

module.exports = { savePhoto, getFullPath, thumbnail, UPLOAD_ROOT };
