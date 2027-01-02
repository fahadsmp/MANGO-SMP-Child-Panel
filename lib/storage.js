'use strict';
// Storage environment detection (Render Persistent Disk vs Ephemeral Container FS)
// and S3-compatible off-site object storage adapter (pure Node crypto AWS SigV4).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ROOT, DATA_DIR, BACKUPS_DIR, UPLOADS_DIR, arg } = require('./paths');
const { HttpError } = require('./secure');

function s3Config() {
  const endpointRaw = String(process.env.BACKUP_S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const bucket = String(process.env.BACKUP_S3_BUCKET || '').trim();
  const region = String(process.env.BACKUP_S3_REGION || 'us-east-1').trim();
  const accessKeyId = String(process.env.BACKUP_S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(process.env.BACKUP_S3_SECRET_ACCESS_KEY || '').trim();
  const prefix = String(process.env.BACKUP_S3_PREFIX || 'mango-smp-backups').trim().replace(/^\/+|\/+$/g, '');
  const configured = !!(endpointRaw && bucket && accessKeyId && secretAccessKey);
  return { endpoint: endpointRaw, bucket, region, accessKeyId, secretAccessKey, prefix, configured };
}

function getStorageStatus() {
  const isRender = !!(process.env.RENDER || process.env.RENDER_SERVICE_ID || process.env.RENDER_INSTANCE_ID);
  const explicitDataDir = Boolean(arg('data') || process.env.CHILD_PANEL_DATA);
  const explicitBackupDir = Boolean(process.env.BACKUP_DIR);
  const defaultLocalDir = path.join(ROOT, 'data');
  const usingDefaultTempPath = DATA_DIR === defaultLocalDir;
  const persistentDiskConfigured = explicitDataDir || explicitBackupDir || (!isRender && !usingDefaultTempPath);

  const s3 = s3Config();
  const warnings = [];
  if (isRender && !persistentDiskConfigured) {
    warnings.push('Render ephemeral container filesystem detected: mount a Persistent Disk (e.g. /var/data) and set CHILD_PANEL_DATA=/var/data so local database & backups survive redeploys.');
  } else if (!persistentDiskConfigured) {
    warnings.push('Using local workspace ./data directory. In production on Render, set CHILD_PANEL_DATA to a mounted Persistent Disk path.');
  }
  if (!s3.configured) {
    warnings.push('Off-site external object storage is not configured (set BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY).');
  }

  return {
    isRender,
    persistentDiskConfigured,
    dataDir: DATA_DIR,
    uploadsDir: UPLOADS_DIR,
    backupsDir: BACKUPS_DIR,
    recommendedMode: s3.configured ? 'EXTERNAL_S3' : (persistentDiskConfigured ? 'PERSISTENT_DISK' : 'LOCAL_STAGING'),
    external: {
      configured: s3.configured,
      provider: s3.configured ? 'S3-Compatible Object Storage' : null,
      bucket: s3.configured ? s3.bucket : '',
      region: s3.configured ? s3.region : '',
      prefix: s3.configured ? s3.prefix : '',
    },
    warnings,
  };
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function hmac(key, msg) {
  return crypto.createHmac('sha256', key).update(msg).digest();
}

function encodeS3Path(p) {
  return p.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

async function s3Request(method, objectKey, bodyBuf = null, extraHeaders = {}) {
  const cfg = s3Config();
  if (!cfg.configured) throw new HttpError(400, 'external_storage_not_configured', 'External S3 backup storage is not configured.');

  const u = new URL(cfg.endpoint);
  const allowInsecureLocal = ['127.0.0.1', 'localhost'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(allowInsecureLocal && u.protocol === 'http:')) {
    throw new HttpError(400, 'invalid_s3_endpoint', 'BACKUP_S3_ENDPOINT must use https://.');
  }

  const keyClean = String(objectKey || '').replace(/^\/+/, '');
  const fullKey = cfg.prefix ? `${cfg.prefix}/${keyClean}` : keyClean;
  const canonicalUri = (u.pathname.replace(/\/+$/, '') || '') + '/' + encodeS3Path(cfg.bucket) + '/' + encodeS3Path(fullKey);

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = bodyBuf ? sha256Hex(bodyBuf) : sha256Hex(Buffer.alloc(0));

  const headers = {
    host: u.host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    ...extraHeaders,
  };

  const sortedNames = Object.keys(headers).map((k) => k.toLowerCase()).sort();
  const canonicalHeaders = sortedNames.map((k) => {
    const origKey = Object.keys(headers).find((h) => h.toLowerCase() === k);
    return `${k}:${String(headers[origKey]).trim()}\n`;
  }).join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(Buffer.from(canonicalRequest, 'utf8'))].join('\n');

  const kDate = hmac(Buffer.from('AWS4' + cfg.secretAccessKey, 'utf8'), dateStamp);
  const kRegion = hmac(kDate, cfg.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authHeader = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const reqHeaders = { ...headers, Authorization: authHeader };
  delete reqHeaders.host;

  const targetUrl = u.origin + canonicalUri;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(targetUrl, {
      method,
      headers: reqHeaders,
      body: bodyBuf || undefined,
      signal: ctrl.signal,
    });
    const buf = Buffer.from(await res.arrayBuffer());
    if (!res.ok) {
      throw new HttpError(502, 'external_storage_error', `External object storage returned HTTP ${res.status}.`);
    }
    return { status: res.status, buffer: buf, key: fullKey };
  } finally {
    clearTimeout(timer);
  }
}

async function uploadBackupBuffer(filename, buf) {
  const res = await s3Request('PUT', filename, buf, { 'Content-Type': 'application/zip' });
  return { externalKey: res.key, bytes: buf.length };
}

async function downloadBackupBuffer(externalKeyOrName) {
  const cfg = s3Config();
  const prefix = cfg.prefix ? cfg.prefix + '/' : '';
  const clean = String(externalKeyOrName || '').startsWith(prefix)
    ? String(externalKeyOrName).slice(prefix.length)
    : String(externalKeyOrName || '');
  const res = await s3Request('GET', clean);
  return res.buffer;
}

async function deleteExternalObject(externalKeyOrName) {
  const cfg = s3Config();
  const prefix = cfg.prefix ? cfg.prefix + '/' : '';
  const clean = String(externalKeyOrName || '').startsWith(prefix)
    ? String(externalKeyOrName).slice(prefix.length)
    : String(externalKeyOrName || '');
  return s3Request('DELETE', clean);
}

function readLocalBackupFile(storagePath) {
  if (!storagePath) return null;
  const resolved = path.resolve(storagePath);
  const backupsRoot = path.resolve(BACKUPS_DIR);
  if (!resolved.startsWith(backupsRoot + path.sep) && resolved !== backupsRoot) {
    throw new HttpError(400, 'invalid_path', 'Invalid backup storage path.');
  }
  if (!fs.existsSync(resolved)) return null;
  return fs.readFileSync(resolved);
}

module.exports = {
  s3Config,
  getStorageStatus,
  uploadBackupBuffer,
  downloadBackupBuffer,
  deleteExternalObject,
  readLocalBackupFile,
};
