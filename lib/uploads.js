'use strict';
// Validated file uploads for global store backgrounds (images and videos).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { UPLOADS_DIR } = require('./paths');
const { HttpError } = require('./secure');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_VIDEO_BYTES = 30 * 1024 * 1024; // 30 MB

const UPLOAD_URL_RE = /^\/uploads\/[a-z0-9_-]+\.(png|jpg|webp|gif|mp4|webm)$/;
const BUILTIN_IMG_RE = /^\/img\/[a-z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/;

function detectMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { kind: 'image', ext: 'png', mime: 'image/png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { kind: 'image', ext: 'jpg', mime: 'image/jpeg' };
  }
  // GIF: GIF87a / GIF89a
  const head6 = buf.slice(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { kind: 'image', ext: 'gif', mime: 'image/gif' };
  }
  // WebP: RIFF....WEBP
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
    return { kind: 'image', ext: 'webp', mime: 'image/webp' };
  }
  // MP4: ....ftyp
  if (buf.slice(4, 8).toString('ascii') === 'ftyp') {
    return { kind: 'video', ext: 'mp4', mime: 'video/mp4' };
  }
  // WebM / Matroska EBML: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { kind: 'video', ext: 'webm', mime: 'video/webm' };
  }
  return null;
}

function saveBackgroundUpload(buf, claimedMime = '') {
  if (!Buffer.isBuffer(buf) || !buf.length) {
    throw new HttpError(400, 'empty_file', 'Uploaded file is empty.');
  }
  const detected = detectMagic(buf);
  if (!detected) {
    throw new HttpError(400, 'unsupported_file', 'Unsupported file format. Allowed: PNG, JPG, WebP, GIF, MP4, WebM.');
  }
  const normMime = String(claimedMime || '').split(';')[0].trim().toLowerCase();
  if (normMime) {
    const isImgMime = normMime.startsWith('image/');
    const isVidMime = normMime.startsWith('video/');
    if ((detected.kind === 'image' && !isImgMime) || (detected.kind === 'video' && !isVidMime)) {
      throw new HttpError(400, 'mime_mismatch', 'File contents do not match the declared media type.');
    }
  }
  const maxBytes = detected.kind === 'image' ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
  if (buf.length > maxBytes) {
    throw new HttpError(413, 'too_large', `${detected.kind === 'image' ? 'Image' : 'Video'} exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
  }
  const filename = `bg-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.${detected.ext}`;
  const dest = path.join(UPLOADS_DIR, filename);
  fs.mkdirSync(UPLOADS_DIR, { recursive: true, mode: 0o755 });
  fs.writeFileSync(dest, buf, { mode: 0o644 });
  return {
    url: '/uploads/' + filename,
    kind: detected.kind,
    mime: detected.mime,
    bytes: buf.length,
  };
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  UPLOAD_URL_RE,
  BUILTIN_IMG_RE,
  detectMagic,
  saveBackgroundUpload,
};
