'use strict';
// Zero-dependency hardened PKZIP builder & parser using Node built-in zlib.
// Enforces path traversal protection, symlink blocking, executable extension denial,
// zip-bomb limits, and CRC-32 + byte-length verification before extraction.
const zlib = require('zlib');
const { HttpError } = require('./secure');

const DEFAULT_MAX_ZIP_BYTES = 60 * 1024 * 1024;
const DEFAULT_MAX_UNCOMPRESSED = 160 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 35 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 600;
const DEFAULT_MAX_RATIO = 120;

const BLOCKED_EXT_RE = /\.(js|mjs|cjs|ts|sh|bash|zsh|bat|cmd|ps1|exe|dll|so|dylib|php|py|rb|pl|html|htm|svg|xhtml|jar)$/i;
const ALLOWED_PATH_RE = /^(manifest\.json|metadata\/[a-z0-9_.-]+\.json|database\/[a-z0-9_.-]+\.json|settings\/[a-z0-9_.-]+\.json|security\/[a-z0-9_.-]+\.json|checksums\/[a-z0-9_.-]+\.json|uploads\/[a-z0-9_-]+\.(png|jpg|jpeg|webp|gif|mp4|webm))$/;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(ts = Date.now()) {
  const d = new Date(ts);
  const year = Math.max(1980, Math.min(2107, d.getUTCFullYear())) - 1980;
  const dosDate = (year << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
  return { dosDate, dosTime };
}

function validateEntryPath(rawName) {
  if (typeof rawName !== 'string' || !rawName || rawName.length > 220) {
    throw new HttpError(400, 'invalid_zip', 'ZIP contains an invalid file path.');
  }
  if (rawName.includes('\0') || rawName.includes('\\') || rawName.startsWith('/') || /^[A-Za-z]:/.test(rawName)) {
    throw new HttpError(400, 'unsafe_zip_path', `Unsafe path rejected in ZIP: ${rawName.slice(0, 60)}`);
  }
  const segs = rawName.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) {
    throw new HttpError(400, 'unsafe_zip_path', `Path traversal rejected in ZIP: ${rawName.slice(0, 60)}`);
  }
  if (BLOCKED_EXT_RE.test(rawName)) {
    throw new HttpError(400, 'unsafe_zip_file', `Disallowed executable or script file in ZIP: ${rawName.slice(0, 60)}`);
  }
  if (!ALLOWED_PATH_RE.test(rawName)) {
    throw new HttpError(400, 'unexpected_zip_file', `Unexpected file outside allowed backup structure: ${rawName.slice(0, 60)}`);
  }
  return rawName;
}

/** Build standard PKZIP archive buffer from [{ name, data }]. */
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = validateEntryPath(entry.name);
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const sum = crc32(raw);
    const deflated = zlib.deflateRawSync(raw, { level: 6 });
    const useDeflate = deflated.length < raw.length;
    const comp = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const { dosDate, dosTime } = dosDateTime(entry.mtime || Date.now());

    // Local File Header (30 bytes)
    const lfh = Buffer.allocUnsafe(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);        // version needed
    lfh.writeUInt16LE(0x0800, 6);    // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(sum, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, comp);

    // Central Directory Header (46 bytes)
    const cdh = Buffer.allocUnsafe(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x031e, 4);    // UNIX + version 3.0
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(sum, 16);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file mode
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

/** Parse and validate PKZIP archive safely, returning Map<name, Buffer>. */
function parseZip(buf, opts = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new HttpError(400, 'invalid_zip', 'Uploaded file is not a valid ZIP archive.');
  }
  const maxZipBytes = opts.maxZipBytes || DEFAULT_MAX_ZIP_BYTES;
  const maxUncompressed = opts.maxUncompressed || DEFAULT_MAX_UNCOMPRESSED;
  const maxEntryBytes = opts.maxEntryBytes || DEFAULT_MAX_ENTRY_BYTES;
  const maxEntries = opts.maxEntries || DEFAULT_MAX_ENTRIES;
  const maxRatio = opts.maxRatio || DEFAULT_MAX_RATIO;

  if (buf.length > maxZipBytes) {
    throw new HttpError(413, 'zip_too_large', `Backup ZIP exceeds ${Math.round(maxZipBytes / (1024 * 1024))} MB upload limit.`);
  }

  // Locate EOCD signature scanning backward up to 65KB + 22 bytes
  let eocdOff = -1;
  const minScan = Math.max(0, buf.length - 65558);
  for (let i = buf.length - 22; i >= minScan; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocdOff = i; break; }
  }
  if (eocdOff < 0) {
    throw new HttpError(400, 'invalid_zip', 'Missing ZIP End of Central Directory header.');
  }

  const diskNo = buf.readUInt16LE(eocdOff + 4);
  const cdDisk = buf.readUInt16LE(eocdOff + 6);
  const entryCount = buf.readUInt16LE(eocdOff + 10);
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);

  if (diskNo !== 0 || cdDisk !== 0) {
    throw new HttpError(400, 'invalid_zip', 'Multi-disk ZIP archives are not supported.');
  }
  if (entryCount === 0 || entryCount > maxEntries) {
    throw new HttpError(400, 'invalid_zip', `ZIP entry count (${entryCount}) exceeds allowed range.`);
  }
  if (cdOffset + cdSize > eocdOff) {
    throw new HttpError(400, 'invalid_zip', 'Corrupt ZIP central directory boundaries.');
  }

  const files = new Map();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let idx = 0; idx < entryCount; idx++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new HttpError(400, 'invalid_zip', 'Corrupt ZIP central directory record.');
    }
    const verMade = buf.readUInt16LE(cursor + 4);
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const extAttr = buf.readUInt32LE(cursor + 38);
    const localOff = buf.readUInt32LE(cursor + 42);

    if (cursor + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new HttpError(400, 'invalid_zip', 'Truncated ZIP central directory entry.');
    }
    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    // Ignore explicit directory records cleanly if harmless, otherwise reject traversal
    if (rawName.endsWith('/')) {
      if (rawName.includes('..') || rawName.includes('\\') || rawName.startsWith('/')) {
        throw new HttpError(400, 'unsafe_zip_path', 'Unsafe directory entry in ZIP.');
      }
      continue;
    }

    // Block encrypted ZIP entries (we use authenticated JSON envelope inside security/ instead)
    if (flags & 0x0001) {
      throw new HttpError(400, 'invalid_zip', 'PKZIP password encryption is not supported; upload standard Mango SMP backup ZIP.');
    }

    // Block UNIX symlinks (mode 0120000)
    const creatorOs = (verMade >> 8) & 0xff;
    if (creatorOs === 3 && ((extAttr >>> 16) & 0o170000) === 0o120000) {
      throw new HttpError(400, 'unsafe_zip_file', `Symlinks are prohibited inside backup ZIPs (${rawName}).`);
    }

    const name = validateEntryPath(rawName);
    if (files.has(name)) {
      throw new HttpError(400, 'invalid_zip', `Duplicate entry in ZIP: ${name}`);
    }
    if (uncompSize > maxEntryBytes) {
      throw new HttpError(413, 'zip_entry_too_large', `Entry ${name} exceeds size limit.`);
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > maxUncompressed) {
      throw new HttpError(413, 'zip_bomb_detected', 'ZIP uncompressed size exceeds safe threshold.');
    }
    if (compSize > 0 && (uncompSize / compSize) > maxRatio && uncompSize > 1024 * 1024) {
      throw new HttpError(400, 'zip_bomb_detected', `Suspicious compression ratio on ${name}.`);
    }
    if (![0, 8].includes(method)) {
      throw new HttpError(400, 'invalid_zip', `Unsupported compression method (${method}) on ${name}.`);
    }

    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) {
      throw new HttpError(400, 'invalid_zip', `Invalid local file header for ${name}.`);
    }
    const lfNameLen = buf.readUInt16LE(localOff + 26);
    const lfExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lfNameLen + lfExtraLen;
    if (dataStart + compSize > buf.length) {
      throw new HttpError(400, 'invalid_zip', `Corrupt or truncated compressed data for ${name}.`);
    }

    const compSlice = buf.subarray(dataStart, dataStart + compSize);
    let data;
    try {
      data = method === 0
        ? Buffer.from(compSlice)
        : zlib.inflateRawSync(compSlice, { maxOutputLength: maxEntryBytes + 1 });
    } catch (_) {
      throw new HttpError(400, 'corrupt_zip', `Failed to decompress entry ${name}.`);
    }
    if (data.length !== uncompSize) {
      throw new HttpError(400, 'corrupt_zip', `Size mismatch on ${name} (expected ${uncompSize}, got ${data.length}).`);
    }
    if (crc32(data) !== expectedCrc) {
      throw new HttpError(400, 'corrupt_zip', `CRC-32 checksum failure on ${name}.`);
    }
    files.set(name, data);
  }

  return files;
}

module.exports = { buildZip, parseZip, crc32, validateEntryPath };
