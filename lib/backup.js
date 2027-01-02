'use strict';
// Mango SMP Backup Manager — Ultimate Edition
// Full A-to-Z snapshot, hardened ZIP export/import, version-safe V2->V3 migration engine,
// selective restore with pre-restore backup & transactional rollback, Render disk + S3 adapter,
// and reliable daily / pre-deployment scheduler & job queue.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const S = require('./secure');
const P = require('./palette');
const U = require('./uploads');
const Zip = require('./zip');
const Storage = require('./storage');
const { ROOT, BACKUPS_DIR, BACKUP_STAGING_DIR, UPLOADS_DIR } = require('./paths');
const { HttpError } = S;

const APP_VERSION = '3.0.0';
const WEBSITE_MAJOR = 3;
const BACKUP_FORMAT_VERSION = 3;
const FEATURE_CONFIG_VERSION = 3;

const SUPPORTED_CATEGORIES = [
  'website_settings',
  'branding_logo',
  'store_config',
  'products_packages',
  'community_cms',
  'customer_data',
  'orders_transactions',
  'email_config',
  'discord_config',
  'maintenance_config',
  'uploaded_files',
];

const SENSITIVE_CATEGORIES = new Set(['customer_data', 'orders_transactions', 'secrets']);

const CATEGORY_SETTING_KEYS = {
  website_settings: [
    'store_name', 'store_description', 'website_url', 'default_colour',
    'leaderboard_enabled', 'show_revenue_leaderboard',
  ],
  branding_logo: [
    'store_icon', 'store_logo', 'store_favicon',
    'bg_type', 'bg_url', 'bg_opacity', 'bg_blur', 'bg_overlay', 'bg_position', 'bg_loop',
    'glass_enabled', 'glass_preset', 'glass_intensity', 'glass_blur', 'glass_transparency',
    'glass_border_intensity', 'glass_reflection_intensity', 'glass_shadow_intensity',
    'glass_corner_roundness', 'glass_highlight_brightness', 'glass_anim_enabled', 'glass_anim_speed',
    'glass_hover_effects', 'glass_floating_effects', 'glass_reflection_movement',
    'glass_accent_color', 'glass_highlight_color',
  ],
  store_config: [
    'mc_host', 'mc_port', 'bedrock_host', 'bedrock_port', 'server_editions',
    'min_deposit_paise', 'max_deposit_paise', 'trust_proxy_hops', 'public_url',
  ],
  email_config: [
    'email_enabled', 'email_provider', 'email_from', 'email_from_name', 'email_reply_to',
    'resend_from_email', 'email_automation_json', 'email_queue_max_retries',
    'email_rate_limit_per_min', 'email_admin_alerts_enabled', 'email_admin_alert_to',
  ],
  discord_config: ['discord_invite', 'discord_client_id', 'discord_log_channel'],
  maintenance_config: [
    'maint_mode', 'maint_enabled', 'maint_emergency', 'maint_status',
    'maint_title', 'maint_announcement', 'maint_message', 'maint_reason',
    'maint_phase', 'maint_stage_desc', 'maint_scheduled_at', 'maint_eta_at',
    'maint_show_countdown', 'maint_auto_start', 'maint_auto_complete',
    'maint_notify_enabled', 'maint_notify_discord', 'maint_notify_email',
    'maint_support_url', 'maint_service_controls', 'maint_scheduled_target_mode',
    'maint_progress_threshold', 'maint_progress',
  ],
  backup_config: [
    'backup_auto_save', 'backup_auto_enabled', 'backup_pre_deploy',
    'backup_daily_enabled', 'backup_verify_enabled', 'backup_retention_days',
  ],
};

const ALL_SUPPORTED_SETTING_KEYS = new Set(Object.values(CATEGORY_SETTING_KEYS).flat());

// Explicit V2 -> V3 setting migration map (older key -> current key)
const V2_SETTING_ALIASES = {
  theme_colour: 'default_colour',
  accent_color: 'default_colour',
  server_ip: 'mc_host',
  server_port: 'mc_port',
  logo_url: 'store_logo',
  icon_url: 'store_icon',
  favicon_url: 'store_favicon',
};

let restoreLock = false;
let autoSaveTimer = null;

function getSchemaVersion() {
  const row = db.get('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations');
  return row ? row.v : 0;
}

function getVersionInfo() {
  return {
    appVersion: APP_VERSION,
    websiteMajor: WEBSITE_MAJOR,
    backupFormatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion: getSchemaVersion(),
    featureConfigVersion: FEATURE_CONFIG_VERSION,
    nodeVersion: process.version,
  };
}

/* ---------- Automatic Save & Backup Settings ---------- */
function getBackupSettings() {
  const b = (k, def = '1') => S.getSetting(k, def) !== '0';
  const retention = Math.min(365, Math.max(1, S.getInt('backup_retention_days', 30)));
  return {
    autoSave: b('backup_auto_save', '1'),
    autoBackup: b('backup_auto_enabled', '1'),
    preDeploy: b('backup_pre_deploy', '1'),
    dailyBackup: b('backup_daily_enabled', '1'),
    verifyBackups: b('backup_verify_enabled', '1'),
    retentionDays: retention,
    lastAutoSaveAt: S.getInt('backup_last_autosave_at', 0) || null,
    lastDailyBackupAt: S.getInt('backup_last_daily_at', 0) || null,
    envPassphraseConfigured: Boolean(process.env.BACKUP_ENCRYPTION_PASSPHRASE),
  };
}

function updateBackupSettings(body, adminEmail, req) {
  const b = body || {};
  const setBool = (k, v) => S.setSetting(k, v ? '1' : '0');
  let retention = S.getInt('backup_retention_days', 30);
  if (b.retentionDays !== undefined) {
    const n = parseInt(b.retentionDays, 10);
    if (!Number.isInteger(n) || n < 1 || n > 365) {
      throw new HttpError(400, 'invalid_input', 'Retention days must be between 1 and 365.');
    }
    retention = n;
  }
  db.tx(() => {
    if (b.autoSave !== undefined) setBool('backup_auto_save', !!b.autoSave);
    if (b.autoBackup !== undefined) setBool('backup_auto_enabled', !!b.autoBackup);
    if (b.preDeploy !== undefined) setBool('backup_pre_deploy', !!b.preDeploy);
    if (b.dailyBackup !== undefined) setBool('backup_daily_enabled', !!b.dailyBackup);
    if (b.verifyBackups !== undefined) setBool('backup_verify_enabled', !!b.verifyBackups);
    if (b.retentionDays !== undefined) S.setSetting('backup_retention_days', String(retention));
  });
  S.audit(adminEmail, 'backup.settings', getBackupSettings(), req);
  return getBackupSettings();
}

/** Lightweight debounced state flush when Automatic Save is ON (does NOT snapshot after every write). */
function triggerAutoSave(reason = 'mutation') {
  if (S.getSetting('backup_auto_save', '1') === '0') return { skipped: true };
  if (autoSaveTimer) return { queued: true };
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    try {
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      S.setSetting('backup_last_autosave_at', String(Date.now()));
    } catch (_) { /* best effort flush */ }
  }, 5000);
  if (typeof autoSaveTimer.unref === 'function') autoSaveTimer.unref();
  return { queued: true, reason };
}

/* ---------- Encrypted Secret Vault Helpers ---------- */
function encryptSecretsVault(secretsObj, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 10) {
    throw new HttpError(400, 'weak_passphrase', 'Backup secret encryption passphrase must be at least 10 characters.');
  }
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = JSON.stringify({ exportedAt: Date.now(), secrets: secretsObj });
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return JSON.stringify({
    format: 'mango-secrets-vault-v1',
    kdf: 'scrypt',
    cipher: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ct.toString('base64'),
  }, null, 2);
}

function decryptSecretsVault(rawJson, passphrase) {
  if (typeof passphrase !== 'string' || !passphrase) {
    throw new HttpError(400, 'passphrase_required', 'A backup encryption passphrase is required to restore encrypted secrets.');
  }
  let vault;
  try { vault = JSON.parse(String(rawJson || '')); } catch (_) {
    throw new HttpError(400, 'invalid_vault', 'Encrypted secret vault is malformed.');
  }
  if (!vault || vault.format !== 'mango-secrets-vault-v1' || !vault.salt || !vault.iv || !vault.tag || !vault.ciphertext) {
    throw new HttpError(400, 'invalid_vault', 'Unsupported secret vault format.');
  }
  const salt = Buffer.from(vault.salt, 'base64');
  const iv = Buffer.from(vault.iv, 'base64');
  const tag = Buffer.from(vault.tag, 'base64');
  const ct = Buffer.from(vault.ciphertext, 'base64');
  const key = crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    const out = Buffer.concat([d.update(ct), d.final()]).toString('utf8');
    const parsed = JSON.parse(out);
    if (!parsed || typeof parsed.secrets !== 'object') throw new Error('invalid payload');
    return parsed.secrets;
  } catch (_) {
    throw new HttpError(403, 'wrong_passphrase', 'Incorrect secret backup passphrase or corrupted vault.');
  }
}

/* ---------- Consistent Snapshot Collection & ZIP Assembly ---------- */
function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function pickSettings(allSettings, keys) {
  const out = {};
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(allSettings, k)) out[k] = allSettings[k];
  }
  return out;
}

function readSafeUploadFiles() {
  if (!fs.existsSync(UPLOADS_DIR)) return [];
  const entries = fs.readdirSync(UPLOADS_DIR, { withFileTypes: true });
  const files = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!/^[a-z0-9_-]+\.(png|jpg|jpeg|webp|gif|mp4|webm)$/.test(ent.name)) continue;
    const full = path.join(UPLOADS_DIR, ent.name);
    const buf = fs.readFileSync(full);
    if (!U.detectMagic(buf)) continue; // never pack unverified/corrupt files
    files.push({ filename: ent.name, data: buf, sha256: sha256(buf), bytes: buf.length });
  }
  files.sort((a, b) => a.filename.localeCompare(b.filename));
  return files;
}

function collectConsistentSnapshot(opts = {}) {
  const versions = getVersionInfo();
  const createdAt = Date.now();
  const publicId = `BKP-${new Date(createdAt).toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  // Atomic consistent read snapshot across all supported tables
  const snap = db.tx(() => {
    const rawSettings = db.all('SELECT key, value, is_secret, updated_at FROM settings ORDER BY key');
    const publicSettings = {};
    const secrets = {};
    for (const row of rawSettings) {
      if (row.is_secret || S.SECRET_KEYS.has(row.key)) {
        if (opts.passphrase) {
          const dec = row.is_secret ? S.decrypt(row.value) : row.value;
          if (dec !== null) secrets[row.key] = dec;
        }
      } else {
        publicSettings[row.key] = row.value;
      }
    }

    const tables = {
      categories: db.all('SELECT * FROM categories ORDER BY id'),
      products: db.all('SELECT * FROM products ORDER BY id'),
      product_rewards: db.all('SELECT * FROM product_rewards ORDER BY id'),
      coupons: db.all('SELECT * FROM coupons ORDER BY id'),
      news_posts: db.all('SELECT * FROM news_posts ORDER BY id'),
      vote_sites: db.all('SELECT * FROM vote_sites ORDER BY id'),
      staff_members: db.all('SELECT * FROM staff_members ORDER BY id'),
      server_rules: db.all('SELECT * FROM server_rules ORDER BY id'),
      customers: db.all('SELECT id, discord_id, discord_username, discord_name, discord_avatar, mc_username, mc_username_lc, mc_linked_at, email, email_lc, email_verified, email_verified_at, email_prefs, accent_color, balance_paise, bg_animation, totp_enabled, created_at, last_login FROM customers ORDER BY id'),
      orders: db.all('SELECT * FROM orders ORDER BY id'),
      order_items: db.all('SELECT * FROM order_items ORDER BY id'),
      delivery_tasks: db.all('SELECT * FROM delivery_tasks ORDER BY id'),
      deposits: db.all('SELECT * FROM deposits ORDER BY id'),
      wallet_transactions: db.all('SELECT * FROM wallet_transactions ORDER BY id'),
      coupon_usages: db.all('SELECT * FROM coupon_usages ORDER BY id'),
      gift_cards: db.all('SELECT * FROM gift_cards ORDER BY id'),
      maintenance_subscribers: db.all('SELECT id, email, email_lc, mc_username, discord_username, status, email_delivery_status, unsubscribe_token, unsubscribed_at, created_at FROM maintenance_subscribers ORDER BY id'),
      maintenance_activity: db.all('SELECT * FROM maintenance_activity ORDER BY id DESC LIMIT 1000'),
      discord_notification_channels: db.all('SELECT * FROM discord_notification_channels ORDER BY channel_key'),
      discord_notifications: db.all('SELECT * FROM discord_notifications ORDER BY id DESC LIMIT 1000'),
      email_templates: db.all('SELECT * FROM email_templates ORDER BY category, template_key'),
      email_logs: db.all('SELECT * FROM email_logs ORDER BY id DESC LIMIT 1000'),
      audit_log: db.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 2000'),
      admin_profiles: db.all('SELECT id, email, role, created_at, updated_at FROM admin ORDER BY id'),
    };

    const migrations = db.all('SELECT version, applied_at FROM schema_migrations ORDER BY version');
    return { publicSettings, secrets, tables, migrations };
  });

  const uploadFiles = readSafeUploadFiles();

  const fileEntries = [];
  const pushJson = (name, obj) => {
    fileEntries.push({ name, data: Buffer.from(JSON.stringify(obj, null, 2), 'utf8'), mtime: createdAt });
  };

  pushJson('metadata/version.json', {
    ...versions,
    createdAt,
    backupId: publicId,
    generator: 'MANGO SMP Backup Manager Ultimate Edition',
  });

  pushJson('metadata/compatibility.json', {
    minRestorableMajor: 1,
    maxSupportedMajor: WEBSITE_MAJOR,
    websiteMajor: WEBSITE_MAJOR,
    schemaVersion: versions.schemaVersion,
    supportedCategories: SUPPORTED_CATEGORIES,
    migrationsApplied: snap.migrations.map((m) => m.version),
    restorePolicy: 'data-only-never-downgrade',
  });

  pushJson('settings/website.json', {
    ...pickSettings(snap.publicSettings, CATEGORY_SETTING_KEYS.website_settings),
    ...pickSettings(snap.publicSettings, CATEGORY_SETTING_KEYS.branding_logo),
  });
  pushJson('settings/store.json', pickSettings(snap.publicSettings, CATEGORY_SETTING_KEYS.store_config));
  pushJson('settings/maintenance.json', pickSettings(snap.publicSettings, CATEGORY_SETTING_KEYS.maintenance_config));
  pushJson('settings/integrations.json', {
    ...pickSettings(snap.publicSettings, CATEGORY_SETTING_KEYS.email_config),
    ...pickSettings(snap.publicSettings, CATEGORY_SETTING_KEYS.discord_config),
    ...pickSettings(snap.publicSettings, CATEGORY_SETTING_KEYS.backup_config),
  });

  pushJson('database/database-backup.json', {
    schemaVersion: versions.schemaVersion,
    driver: db.driver,
    exportedAt: createdAt,
    settings: snap.publicSettings,
    tables: snap.tables,
  });

  for (const uf of uploadFiles) {
    fileEntries.push({ name: 'uploads/' + uf.filename, data: uf.data, mtime: createdAt });
  }

  let hasEncryptedSecrets = false;
  if (opts.passphrase) {
    pushJson('security/encrypted-secrets.json', JSON.parse(encryptSecretsVault(snap.secrets, opts.passphrase)));
    hasEncryptedSecrets = true;
  }

  // Compute per-file SHA-256 checksums before creating checksums/sha256.json and manifest.json
  const fileChecksums = {};
  for (const fe of fileEntries) {
    fileChecksums[fe.name] = { sha256: sha256(fe.data), bytes: fe.data.length };
  }
  const canonicalDigestInput = Object.keys(fileChecksums).sort().map((k) => `${k}:${fileChecksums[k].sha256}`).join('\n');
  const snapshotHash = sha256(Buffer.from(canonicalDigestInput, 'utf8'));

  pushJson('checksums/sha256.json', {
    algorithm: 'sha256',
    snapshotHash,
    files: fileChecksums,
  });

  const manifest = {
    backupId: publicId,
    name: opts.name || `MangoSMP_Backup_${new Date(createdAt).toISOString().slice(0, 10)}.zip`,
    kind: opts.kind || 'MANUAL',
    createdAt,
    createdBy: opts.adminEmail || 'system',
    versions,
    snapshotHash,
    hasEncryptedSecrets,
    secretExported: hasEncryptedSecrets,
    plaintextSecretsIncluded: false,
    categories: SUPPORTED_CATEGORIES,
    counts: {
      settings: Object.keys(snap.publicSettings).length,
      categories: snap.tables.categories.length,
      products: snap.tables.products.length,
      productRewards: snap.tables.product_rewards.length,
      coupons: snap.tables.coupons.length,
      newsPosts: snap.tables.news_posts.length,
      voteSites: snap.tables.vote_sites.length,
      staffMembers: snap.tables.staff_members.length,
      serverRules: snap.tables.server_rules.length,
      customers: snap.tables.customers.length,
      orders: snap.tables.orders.length,
      deposits: snap.tables.deposits.length,
      walletTransactions: snap.tables.wallet_transactions.length,
      giftCards: snap.tables.gift_cards.length,
      subscribers: snap.tables.maintenance_subscribers.length,
      uploads: uploadFiles.length,
    },
  };

  pushJson('manifest.json', manifest);

  const zipBuf = Zip.buildZip(fileEntries);
  const zipSha256 = sha256(zipBuf);
  return { publicId, createdAt, manifest, zipBuf, zipSha256 };
}

/* ---------- Integrity Verification ---------- */
function verifyZipBufferIntegrity(zipBuf) {
  const files = Zip.parseZip(zipBuf);
  const reqFiles = ['manifest.json', 'metadata/version.json', 'checksums/sha256.json', 'database/database-backup.json'];
  for (const rf of reqFiles) {
    if (!files.has(rf)) {
      throw new HttpError(400, 'invalid_backup_structure', `Backup ZIP is missing required file: ${rf}`);
    }
  }

  let manifest; let versionMeta; let checksumDoc; let dbDoc;
  try {
    manifest = JSON.parse(files.get('manifest.json').toString('utf8'));
    versionMeta = JSON.parse(files.get('metadata/version.json').toString('utf8'));
    checksumDoc = JSON.parse(files.get('checksums/sha256.json').toString('utf8'));
    dbDoc = JSON.parse(files.get('database/database-backup.json').toString('utf8'));
  } catch (_) {
    throw new HttpError(400, 'corrupt_backup_json', 'Backup metadata JSON is corrupt or unreadable.');
  }

  if (!manifest || !checksumDoc || checksumDoc.algorithm !== 'sha256' || !checksumDoc.files || typeof checksumDoc.files !== 'object') {
    throw new HttpError(400, 'invalid_checksums', 'Backup checksum manifest is invalid.');
  }

  // Verify every listed file against its SHA-256 digest
  for (const [entryName, expected] of Object.entries(checksumDoc.files)) {
    const fbuf = files.get(entryName);
    if (!fbuf) {
      throw new HttpError(400, 'corrupt_backup_missing_file', `Integrity verification failed: missing entry ${entryName}`);
    }
    const actualSha = sha256(fbuf);
    if (actualSha !== expected.sha256 || fbuf.length !== expected.bytes) {
      throw new HttpError(400, 'checksum_mismatch', `Integrity verification failed: checksum mismatch on ${entryName}`);
    }
  }
  const canonicalInput = Object.keys(checksumDoc.files).sort().map((k) => `${k}:${checksumDoc.files[k].sha256}`).join('\n');
  const actualSnapHash = sha256(Buffer.from(canonicalInput, 'utf8'));
  if (checksumDoc.snapshotHash && actualSnapHash !== checksumDoc.snapshotHash) {
    throw new HttpError(400, 'checksum_mismatch', 'Global backup snapshot checksum mismatch.');
  }

  // Verify every upload media asset with magic bytes
  for (const [entryName, fbuf] of files.entries()) {
    if (entryName.startsWith('uploads/')) {
      const magic = U.detectMagic(fbuf);
      if (!magic) {
        throw new HttpError(400, 'unsafe_upload_asset', `Uploaded asset ${entryName} failed magic-byte validation.`);
      }
    }
  }

  return { files, manifest, versionMeta, checksumDoc, dbDoc };
}

/* ---------- Create & Save Backup ---------- */
async function createBackupSnapshot({ kind = 'MANUAL', name = '', adminEmail = 'system', passphrase = '', notes = '', req = null } = {}) {
  const validKind = ['MANUAL', 'AUTO_DAILY', 'PRE_DEPLOY', 'PRE_RESTORE'].includes(kind) ? kind : 'MANUAL';
  const cfg = getBackupSettings();
  const snap = collectConsistentSnapshot({ kind: validKind, name, adminEmail, passphrase });

  let verified = false;
  if (cfg.verifyBackups || validKind === 'PRE_RESTORE' || validKind === 'MANUAL') {
    verifyZipBufferIntegrity(snap.zipBuf);
    verified = true;
  }

  const cleanDate = new Date(snap.createdAt).toISOString().slice(0, 10);
  const fileName = `${snap.publicId}_${cleanDate}.zip`;
  const storageInfo = Storage.getStorageStatus();
  const localPath = path.join(BACKUPS_DIR, fileName);
  const tmpPath = localPath + '.tmp';

  fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(tmpPath, snap.zipBuf, { mode: 0o600 });
  fs.renameSync(tmpPath, localPath);

  let storageLocation = storageInfo.persistentDiskConfigured ? 'PERSISTENT_DISK' : 'LOCAL_STAGING';
  let externalKey = '';
  let extWarning = '';

  if (Storage.s3Config().configured) {
    try {
      const up = await Storage.uploadBackupBuffer(fileName, snap.zipBuf);
      storageLocation = 'EXTERNAL_S3';
      externalKey = up.externalKey;
    } catch (e) {
      extWarning = String(e.message || 'Off-site S3 upload failed');
    }
  }

  const expiresAt = snap.createdAt + (cfg.retentionDays * 864e5);
  db.run(
    `INSERT INTO backups(public_id,name,kind,website_version,backup_format_version,schema_version,feature_version,size_bytes,storage_location,storage_path,external_key,status,verification_status,checksum_sha256,manifest_json,notes,created_by,created_at,expires_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    snap.publicId,
    snap.manifest.name,
    validKind,
    snap.manifest.versions.appVersion,
    snap.manifest.versions.backupFormatVersion,
    snap.manifest.versions.schemaVersion,
    snap.manifest.versions.featureConfigVersion,
    snap.zipBuf.length,
    storageLocation,
    localPath,
    externalKey,
    extWarning ? 'PARTIAL' : 'COMPLETED',
    verified ? 'VERIFIED' : 'UNVERIFIED',
    snap.zipSha256,
    JSON.stringify(snap.manifest),
    extWarning ? `${notes ? notes + ' · ' : ''}S3 warning: ${extWarning}` : notes,
    adminEmail,
    snap.createdAt,
    expiresAt,
  );

  if (validKind === 'AUTO_DAILY') S.setSetting('backup_last_daily_at', String(snap.createdAt));
  S.audit(adminEmail, 'backup.create', { publicId: snap.publicId, kind: validKind, bytes: snap.zipBuf.length, storageLocation, verified }, req);

  // Enforce retention policy without ever deleting the last valid verified backup
  pruneExpiredBackups(snap.createdAt);

  return {
    backup: formatBackupRow(db.get('SELECT * FROM backups WHERE public_id = ?', snap.publicId)),
    storageWarning: extWarning || null,
    zipBuffer: snap.zipBuf,
  };
}

function formatBackupRow(r) {
  if (!r) return null;
  let manifest = {};
  try { manifest = JSON.parse(r.manifest_json || '{}'); } catch (_) {}
  return {
    id: r.public_id,
    name: r.name,
    kind: r.kind,
    websiteVersion: r.website_version,
    backupFormatVersion: r.backup_format_version,
    schemaVersion: r.schema_version,
    featureVersion: r.feature_version,
    sizeBytes: r.size_bytes,
    storageLocation: r.storage_location,
    externalKey: r.external_key || '',
    status: r.status,
    verificationStatus: r.verification_status,
    checksumSha256: r.checksum_sha256,
    notes: r.notes || '',
    counts: manifest.counts || {},
    hasEncryptedSecrets: !!manifest.hasEncryptedSecrets,
    createdBy: r.created_by,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
  };
}

function listBackups(limit = 50) {
  const lim = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  return db.all('SELECT * FROM backups ORDER BY created_at DESC, id DESC LIMIT ?', lim).map(formatBackupRow);
}

async function getBackupZipBuffer(publicId) {
  const row = db.get('SELECT * FROM backups WHERE public_id = ?', String(publicId || '').slice(0, 40));
  if (!row) throw new HttpError(404, 'not_found', 'Backup not found.');
  let buf = Storage.readLocalBackupFile(row.storage_path);
  if (!buf && row.external_key && Storage.s3Config().configured) {
    buf = await Storage.downloadBackupBuffer(row.external_key);
  }
  if (!buf) throw new HttpError(404, 'backup_file_missing', 'Backup archive file could not be located on storage.');
  if (sha256(buf) !== row.checksum_sha256) {
    throw new HttpError(400, 'corrupt_backup', 'Backup file checksum no longer matches recorded manifest.');
  }
  return { row, buffer: buf };
}

async function verifyStoredBackup(publicId, adminEmail, req) {
  const row = db.get('SELECT * FROM backups WHERE public_id = ?', String(publicId || '').slice(0, 40));
  if (!row) throw new HttpError(404, 'not_found', 'Backup not found.');
  try {
    const { buffer } = await getBackupZipBuffer(publicId);
    verifyZipBufferIntegrity(buffer);
    db.run("UPDATE backups SET verification_status = 'VERIFIED' WHERE public_id = ?", row.public_id);
    S.audit(adminEmail, 'backup.verify', { publicId: row.public_id, ok: true }, req);
    return { ok: true, backup: formatBackupRow(db.get('SELECT * FROM backups WHERE public_id = ?', row.public_id)) };
  } catch (e) {
    db.run("UPDATE backups SET verification_status = 'FAILED' WHERE public_id = ?", row.public_id);
    S.audit(adminEmail, 'backup.verify', { publicId: row.public_id, ok: false, error: e.message }, req);
    throw e;
  }
}

async function deleteBackup(publicId, adminEmail, req) {
  const row = db.get('SELECT * FROM backups WHERE public_id = ?', String(publicId || '').slice(0, 40));
  if (!row) throw new HttpError(404, 'not_found', 'Backup not found.');

  // Guard: never delete the only remaining valid verified backup
  const verifiedCount = db.get("SELECT COUNT(*) AS n FROM backups WHERE verification_status = 'VERIFIED' AND status = 'COMPLETED'").n;
  if (row.verification_status === 'VERIFIED' && row.status === 'COMPLETED' && verifiedCount <= 1) {
    throw new HttpError(409, 'last_valid_backup', 'Cannot delete the only remaining verified backup.');
  }

  db.run('DELETE FROM backups WHERE public_id = ?', row.public_id);
  try {
    if (row.storage_path && fs.existsSync(row.storage_path)) fs.unlinkSync(row.storage_path);
  } catch (_) {}
  if (row.external_key && Storage.s3Config().configured) {
    Storage.deleteExternalObject(row.external_key).catch(() => {});
  }
  S.audit(adminEmail, 'backup.delete', { publicId: row.public_id }, req);
  return { ok: true };
}

function pruneExpiredBackups(now = Date.now()) {
  const verifiedIds = db.all("SELECT public_id FROM backups WHERE verification_status = 'VERIFIED' AND status = 'COMPLETED' ORDER BY created_at DESC");
  const keepId = verifiedIds.length ? verifiedIds[0].public_id : null;
  const expired = db.all('SELECT * FROM backups WHERE expires_at IS NOT NULL AND expires_at < ?', now);
  let removed = 0;
  for (const row of expired) {
    if (row.public_id === keepId && verifiedIds.length <= 1) continue; // never remove last valid backup
    db.run('DELETE FROM backups WHERE public_id = ?', row.public_id);
    try { if (row.storage_path && fs.existsSync(row.storage_path)) fs.unlinkSync(row.storage_path); } catch (_) {}
    if (row.external_key && Storage.s3Config().configured) Storage.deleteExternalObject(row.external_key).catch(() => {});
    removed++;
    if (row.public_id === keepId) verifiedIds.shift();
  }
  return removed;
}

/* ---------- Version-Safe Migration Engine & Restore Preview ---------- */
function parseVersionMajor(verMeta = {}, manifest = {}) {
  if (Number.isInteger(verMeta.websiteMajor)) return verMeta.websiteMajor;
  const str = String(verMeta.appVersion || manifest.websiteVersion || '3.0.0');
  const m = /^(\d+)/.exec(str);
  return m ? parseInt(m[1], 10) : 3;
}

function extractSettingsMap(files, dbDoc) {
  const merged = {};
  if (dbDoc && dbDoc.settings && typeof dbDoc.settings === 'object') {
    Object.assign(merged, dbDoc.settings);
  }
  for (const f of ['settings/website.json', 'settings/store.json', 'settings/maintenance.json', 'settings/integrations.json']) {
    if (files.has(f)) {
      try {
        const parsed = JSON.parse(files.get(f).toString('utf8'));
        if (parsed && typeof parsed === 'object') Object.assign(merged, parsed);
      } catch (_) {
        throw new HttpError(400, 'corrupt_backup', `Corrupt settings JSON in ${f}`);
      }
    }
  }
  return merged;
}

function analyzeVersionMigration(files, manifest, versionMeta, dbDoc) {
  const backupMajor = parseVersionMajor(versionMeta, manifest);
  const backupSchema = Number(versionMeta.schemaVersion || dbDoc.schemaVersion || 1);
  const backupFormat = Number(versionMeta.backupFormatVersion || 1);
  const liveSchema = getSchemaVersion();

  if (backupMajor > WEBSITE_MAJOR) {
    return {
      compatible: false,
      blockReason: `Backup belongs to newer unsupported website version V${backupMajor}. Current server is V${WEBSITE_MAJOR}.`,
      backupMajor,
      backupSchema,
      backupFormat,
    };
  }

  const rawSettings = extractSettingsMap(files, dbDoc);
  const migratedSettings = {};
  const migratedKeys = [];
  const ignoredUnknownKeys = [];

  for (const [k, rawVal] of Object.entries(rawSettings)) {
    if (S.SECRET_KEYS.has(k)) continue; // never accept plaintext secrets via non-vault settings
    let targetKey = k;
    let val = rawVal;

    // V2 -> V3 key alias migration
    if (V2_SETTING_ALIASES[k]) {
      targetKey = V2_SETTING_ALIASES[k];
      migratedKeys.push({ from: k, to: targetKey });
    }

    if (targetKey === 'default_colour' && val && !P.valid(String(val))) {
      ignoredUnknownKeys.push({ key: k, reason: 'Unsupported legacy palette colour' });
      continue;
    }

    if (ALL_SUPPORTED_SETTING_KEYS.has(targetKey)) {
      migratedSettings[targetKey] = val;
    } else {
      ignoredUnknownKeys.push({ key: k, reason: 'Legacy or unknown setting key skipped safely' });
    }
  }

  // V2 compatibility: if V2 had maint_enabled='1' without maint_mode, map cleanly to UPDATING
  if (backupMajor <= 2 && migratedSettings.maint_enabled === '1' && !migratedSettings.maint_mode) {
    migratedSettings.maint_mode = 'UPDATING';
    migratedKeys.push({ from: 'maint_enabled', to: 'maint_mode (UPDATING)' });
  }

  // Compare against live V3 settings to guarantee V3 settings missing in backup survive cleanly
  const liveRows = db.all('SELECT key, value FROM settings WHERE is_secret = 0');
  const liveMap = Object.fromEntries(liveRows.map((r) => [r.key, r.value]));

  const preservedLiveKeys = [];
  const conflicts = [];
  const toApplyKeys = [];

  for (const k of Object.keys(migratedSettings)) {
    const nextVal = migratedSettings[k] === null || migratedSettings[k] === undefined ? '' : String(migratedSettings[k]);
    const curVal = liveMap[k];
    if (curVal !== undefined && curVal !== nextVal) {
      conflicts.push({ key: k, currentValue: String(curVal).slice(0, 120), backupValue: nextVal.slice(0, 120) });
    }
    toApplyKeys.push(k);
  }
  for (const liveKey of ALL_SUPPORTED_SETTING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(migratedSettings, liveKey) && liveMap[liveKey] !== undefined) {
      preservedLiveKeys.push(liveKey);
    }
  }

  // Detect any /uploads/<file> referenced by backup settings that are missing from ZIP and local uploads/
  const uploadEntries = new Set([...files.keys()].filter((n) => n.startsWith('uploads/')).map((n) => n.slice('uploads/'.length)));
  const missingFiles = [];
  if (migratedSettings.bg_url && String(migratedSettings.bg_url).startsWith('/uploads/')) {
    const fname = String(migratedSettings.bg_url).slice('/uploads/'.length);
    if (!uploadEntries.has(fname) && !fs.existsSync(path.join(UPLOADS_DIR, fname))) {
      missingFiles.push(migratedSettings.bg_url);
    }
  }

  const warnings = [];
  if (backupMajor < WEBSITE_MAJOR) {
    warnings.push(`Older V${backupMajor} backup detected: compatible data will be migrated forward cleanly while V${WEBSITE_MAJOR} architecture, database schema v${liveSchema}, and newer V${WEBSITE_MAJOR} features remain intact.`);
  }
  if (preservedLiveKeys.length) {
    warnings.push(`${preservedLiveKeys.length} V${WEBSITE_MAJOR} setting(s) not present in this backup will be preserved automatically.`);
  }
  if (missingFiles.length) {
    warnings.push(`Referenced upload file(s) missing from backup: ${missingFiles.join(', ')}`);
  }

  return {
    compatible: true,
    willUpgradeV2ToV3: backupMajor < WEBSITE_MAJOR,
    backupMajor,
    backupAppVersion: String(versionMeta.appVersion || `${backupMajor}.0.0`),
    backupFormat,
    backupSchema,
    liveVersions: getVersionInfo(),
    migratedSettings,
    migratedKeys,
    ignoredUnknownKeys,
    preservedLiveKeys,
    conflicts,
    missingFiles,
    warnings,
    toApplyKeys,
  };
}

function inspectUploadedZip(zipBuf, filename, adminEmail, req) {
  // Clean up expired previews
  const now = Date.now();
  const expired = db.all('SELECT staged_path FROM restore_previews WHERE expires_at < ?', now);
  for (const e of expired) { try { if (e.staged_path && fs.existsSync(e.staged_path)) fs.unlinkSync(e.staged_path); } catch (_) {} }
  db.run('DELETE FROM restore_previews WHERE expires_at < ?', now);

  const { files, manifest, versionMeta, dbDoc } = verifyZipBufferIntegrity(zipBuf);
  const analysis = analyzeVersionMigration(files, manifest, versionMeta, dbDoc);
  if (!analysis.compatible) {
    throw new HttpError(400, 'incompatible_version', analysis.blockReason);
  }

  const tables = (dbDoc && dbDoc.tables) || {};
  const uploadCount = [...files.keys()].filter((n) => n.startsWith('uploads/')).length;
  const counts = {
    settings: Object.keys(analysis.migratedSettings).length,
    categories: (tables.categories || []).length,
    products: (tables.products || []).length,
    coupons: (tables.coupons || []).length,
    communityCms: (tables.news_posts || []).length + (tables.vote_sites || []).length + (tables.staff_members || []).length + (tables.server_rules || []).length,
    customers: (tables.customers || []).length,
    orders: (tables.orders || []).length,
    deposits: (tables.deposits || []).length,
    walletTransactions: (tables.wallet_transactions || []).length,
    giftCards: (tables.gift_cards || []).length,
    subscribers: (tables.maintenance_subscribers || []).length,
    uploads: uploadCount,
  };

  const hasEncryptedSecrets = files.has('security/encrypted-secrets.json');
  const token = 'RPRV-' + crypto.randomBytes(12).toString('hex').toUpperCase();
  const stagedPath = path.join(BACKUP_STAGING_DIR, `${token}.zip`);
  fs.mkdirSync(BACKUP_STAGING_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(stagedPath, zipBuf, { mode: 0o600 });

  const previewSummary = {
    previewToken: token,
    filename: S.cleanStr(filename || 'backup.zip', 120) || 'backup.zip',
    zipSha256: sha256(zipBuf),
    verified: true,
    versions: {
      backupAppVersion: analysis.backupAppVersion,
      backupMajor: analysis.backupMajor,
      backupFormat: analysis.backupFormat,
      backupSchema: analysis.backupSchema,
      current: analysis.liveVersions,
    },
    compatibility: {
      compatible: true,
      willMigrateOlderData: analysis.willUpgradeV2ToV3,
      warnings: analysis.warnings,
      missingFiles: analysis.missingFiles,
    },
    settingsAnalysis: {
      applicableCount: analysis.toApplyKeys.length,
      preservedLiveKeys: analysis.preservedLiveKeys,
      migratedKeys: analysis.migratedKeys,
      ignoredUnknownKeys: analysis.ignoredUnknownKeys,
      conflicts: analysis.conflicts.slice(0, 50),
    },
    counts,
    hasEncryptedSecrets,
    availableCategories: SUPPORTED_CATEGORIES.concat(hasEncryptedSecrets ? ['secrets'] : []),
    sensitiveCategories: [...SENSITIVE_CATEGORIES],
    createdAt: now,
    expiresAt: now + 30 * 60 * 1000,
  };

  db.run(
    'INSERT INTO restore_previews(token,created_by,filename,zip_sha256,preview_json,staged_path,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?)',
    token,
    adminEmail,
    previewSummary.filename,
    previewSummary.zipSha256,
    JSON.stringify(previewSummary),
    stagedPath,
    now,
    previewSummary.expiresAt,
  );
  S.audit(adminEmail, 'backup.preview', { token, filename: previewSummary.filename, backupMajor: analysis.backupMajor }, req);
  return previewSummary;
}

/* ---------- Version-Safe Selective Restore + Pre-Restore Snapshot + Rollback ---------- */
function filterRowCols(row, allowedCols) {
  const out = {};
  for (const col of allowedCols) {
    if (Object.prototype.hasOwnProperty.call(row, col)) out[col] = row[col];
  }
  return out;
}

function upsertByCols(table, pkCol, row, cols, defaults = {}) {
  const merged = { ...defaults, ...filterRowCols(row, cols) };
  const useCols = cols.filter((c) => Object.prototype.hasOwnProperty.call(merged, c));
  const vals = useCols.map((c) => merged[c]);
  const placeholders = useCols.map(() => '?').join(',');
  const updates = useCols.filter((c) => c !== pkCol).map((c) => `${c}=excluded.${c}`).join(',');
  const sql = updates
    ? `INSERT INTO ${table}(${useCols.join(',')}) VALUES (${placeholders}) ON CONFLICT(${pkCol}) DO UPDATE SET ${updates}`
    : `INSERT OR IGNORE INTO ${table}(${useCols.join(',')}) VALUES (${placeholders})`;
  db.run(sql, ...vals);
}

async function executeRestore({
  previewToken,
  backupId,
  categories,
  confirm = false,
  confirmSensitive = false,
  passphrase = '',
  adminEmail = 'admin',
  req = null,
  _testSimulateFailure = false,
} = {}) {
  if (!confirm) {
    throw new HttpError(400, 'confirmation_required', 'Explicit administrator confirmation is required before restoration.');
  }
  if (restoreLock) {
    throw new HttpError(409, 'restore_in_progress', 'Another restore operation is already running.');
  }
  restoreLock = true;

  let stagedZipBuf = null;
  let stagedFileToDelete = null;
  let preRestoreBackup = null;
  const restoredUploadsRollback = [];
  const addedUploadsRollback = [];

  try {
    // Allow restoring directly from history backupId OR from uploaded staged previewToken
    if (previewToken) {
      const prv = db.get('SELECT * FROM restore_previews WHERE token = ?', String(previewToken).slice(0, 60));
      if (!prv) throw new HttpError(404, 'preview_not_found', 'Restore preview expired or not found. Re-upload the backup ZIP.');
      if (prv.expires_at < Date.now()) throw new HttpError(410, 'preview_expired', 'Restore preview expired. Re-upload to generate a fresh preview.');
      if (prv.created_by !== adminEmail) throw new HttpError(403, 'forbidden', 'This restore preview belongs to a different administrator session.');
      if (!fs.existsSync(prv.staged_path)) throw new HttpError(404, 'staged_file_missing', 'Staged ZIP is no longer available.');
      stagedZipBuf = fs.readFileSync(prv.staged_path);
      if (sha256(stagedZipBuf) !== prv.zip_sha256) throw new HttpError(400, 'corrupt_backup', 'Staged ZIP failed integrity re-check.');
      stagedFileToDelete = prv.staged_path;
    } else if (backupId) {
      const got = await getBackupZipBuffer(backupId);
      stagedZipBuf = got.buffer;
    } else {
      throw new HttpError(400, 'missing_source', 'Provide previewToken or backupId to restore.');
    }

    const sel = Array.isArray(categories)
      ? categories.map((c) => String(c))
      : ['website_settings', 'branding_logo', 'store_config'];
    const selectedSet = new Set(sel.filter((c) => SUPPORTED_CATEGORIES.includes(c) || c === 'secrets'));
    if (!selectedSet.size) {
      throw new HttpError(400, 'no_categories', 'Select at least one supported data category to restore.');
    }

    const touchesSensitive = [...selectedSet].some((c) => SENSITIVE_CATEGORIES.has(c));
    if (touchesSensitive && !confirmSensitive) {
      throw new HttpError(400, 'sensitive_confirmation_required', 'Explicit confirmation is required when restoring customer, order, transaction, or secret data.');
    }

    const { files, manifest, versionMeta, dbDoc } = verifyZipBufferIntegrity(stagedZipBuf);
    const analysis = analyzeVersionMigration(files, manifest, versionMeta, dbDoc);
    if (!analysis.compatible) {
      throw new HttpError(400, 'incompatible_version', analysis.blockReason);
    }

    let decryptedSecrets = null;
    if (selectedSet.has('secrets')) {
      if (!files.has('security/encrypted-secrets.json')) {
        throw new HttpError(400, 'no_secrets_vault', 'This backup ZIP does not contain an encrypted secrets vault.');
      }
      decryptedSecrets = decryptSecretsVault(files.get('security/encrypted-secrets.json').toString('utf8'), passphrase);
    }

    // Step 1: Mandatory pre-restore backup + verification of live state BEFORE touching anything
    preRestoreBackup = await createBackupSnapshot({
      kind: 'PRE_RESTORE',
      adminEmail,
      notes: `Automatic pre-restore safety snapshot before restoring ${manifest.backupId || 'uploaded ZIP'}`,
      req,
    });

    // Step 2: Prepare file uploads staging outside live directory
    const tables = (dbDoc && dbDoc.tables) || {};
    const restoredSummary = { categories: [...selectedSet], settingsUpdated: 0, recordsRestored: 0, uploadsRestored: 0, preservedV3Settings: analysis.preservedLiveKeys };

    // Step 3: Execute transactional database restore + post-restore integrity & FK checks
    db.tx(() => {
      // A. Restore selected settings categories (never touch secrets unless vault confirmed; never delete missing V3 keys)
      for (const cat of ['website_settings', 'branding_logo', 'store_config', 'email_config', 'discord_config', 'maintenance_config']) {
        if (!selectedSet.has(cat)) continue;
        const allowedKeys = CATEGORY_SETTING_KEYS[cat] || [];
        for (const k of allowedKeys) {
          if (Object.prototype.hasOwnProperty.call(analysis.migratedSettings, k)) {
            S.setSetting(k, analysis.migratedSettings[k]);
            restoredSummary.settingsUpdated++;
          }
        }
      }

      // Restore Discord channel notification toggles safely (without webhook secrets)
      if (selectedSet.has('discord_config') && Array.isArray(tables.discord_notification_channels)) {
        for (const ch of tables.discord_notification_channels) {
          if (!['maintenance', 'store', 'security', 'system'].includes(ch.channel_key)) continue;
          db.run(
            `INSERT INTO discord_notification_channels(channel_key,enabled,last_status,last_retry_count,last_error,last_success_at,last_failure_at,updated_at)
             VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(channel_key) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at`,
            ch.channel_key, ch.enabled ? 1 : 0, ch.last_status || 'IDLE', ch.last_retry_count || 0, ch.last_error || '', ch.last_success_at || null, ch.last_failure_at || null, Date.now(),
          );
          restoredSummary.recordsRestored++;
        }
      }

      // Restore encrypted secret vault only if explicitly requested and decrypted with valid passphrase
      if (selectedSet.has('secrets') && decryptedSecrets) {
        for (const [sk, sv] of Object.entries(decryptedSecrets)) {
          if (S.SECRET_KEYS.has(sk) && sv !== null && sv !== undefined) {
            S.setSetting(sk, sv);
            restoredSummary.settingsUpdated++;
          }
        }
      }

      // B. Community CMS tables
      if (selectedSet.has('community_cms')) {
        if (Array.isArray(tables.news_posts)) {
          db.run('DELETE FROM news_posts');
          for (const row of tables.news_posts) {
            upsertByCols('news_posts', 'id', row, ['id', 'title', 'category', 'summary', 'body', 'image_url', 'pinned', 'published', 'author', 'created_at', 'updated_at']);
            restoredSummary.recordsRestored++;
          }
        }
        if (Array.isArray(tables.vote_sites)) {
          db.run('DELETE FROM vote_sites');
          for (const row of tables.vote_sites) {
            upsertByCols('vote_sites', 'id', row, ['id', 'name', 'url', 'reward_text', 'cooldown_hours', 'sort', 'active', 'created_at']);
            restoredSummary.recordsRestored++;
          }
        }
        if (Array.isArray(tables.staff_members)) {
          db.run('DELETE FROM staff_members');
          for (const row of tables.staff_members) {
            upsertByCols('staff_members', 'id', row, ['id', 'name', 'role', 'mc_username', 'discord_tag', 'profile_url', 'bio', 'colour', 'sort', 'active', 'created_at'], { profile_url: '' });
            restoredSummary.recordsRestored++;
          }
        }
        if (Array.isArray(tables.server_rules)) {
          db.run('DELETE FROM server_rules');
          for (const row of tables.server_rules) {
            upsertByCols('server_rules', 'id', row, ['id', 'category', 'title', 'description', 'punishment', 'sort', 'active', 'created_at']);
            restoredSummary.recordsRestored++;
          }
        }
      }

      // C. Maintenance subscribers & Email templates
      if (selectedSet.has('maintenance_config') && Array.isArray(tables.maintenance_subscribers)) {
        for (const sub of tables.maintenance_subscribers) {
          upsertByCols('maintenance_subscribers', 'email_lc', sub, ['email', 'email_lc', 'mc_username', 'discord_username', 'status', 'email_delivery_status', 'unsubscribe_token', 'unsubscribed_at', 'created_at'], {
            mc_username: '', discord_username: '', status: 'ACTIVE', email_delivery_status: 'SKIPPED',
          });
          restoredSummary.recordsRestored++;
        }
      }
      if (selectedSet.has('email_config') && Array.isArray(tables.email_templates)) {
        for (const tpl of tables.email_templates) {
          upsertByCols('email_templates', 'template_key', tpl, ['template_key', 'category', 'name', 'enabled', 'subject', 'heading', 'body_template', 'cta_label', 'cta_url', 'sender_name', 'is_customized', 'updated_by', 'updated_at'], {
            enabled: 1, cta_label: '', cta_url: '', sender_name: '', is_customized: 0, updated_by: 'restore',
          });
          restoredSummary.recordsRestored++;
        }
      }

      // D. Dependency-safe order when restoring products/customers/orders:
      // Clear children before parents ONLY when replacing full transactional dataset;
      // otherwise upsert safely so live customers/orders/coupon_usages remain untouched!
      const replacingFullOrders = selectedSet.has('orders_transactions');
      const replacingCustomers = selectedSet.has('customer_data');

      if (replacingFullOrders) {
        db.run('DELETE FROM delivery_tokens');
        db.run('DELETE FROM delivery_tasks');
        db.run('DELETE FROM order_items');
        db.run('DELETE FROM coupon_usages');
        db.run('DELETE FROM wallet_transactions');
        db.run('DELETE FROM deposits');
        db.run('DELETE FROM gift_cards');
        db.run('DELETE FROM orders');
      }

      if (replacingCustomers && replacingFullOrders) {
        db.run('DELETE FROM auth_challenges');
        db.run('DELETE FROM customers');
      }

      if (selectedSet.has('products_packages')) {
        // Safe product/category/coupon restoration preserving live coupon_usages if orders_transactions wasn't selected
        if (Array.isArray(tables.categories)) {
          if (replacingFullOrders) db.run('DELETE FROM categories');
          for (const row of tables.categories) {
            upsertByCols('categories', 'id', row, ['id', 'name', 'description', 'image_url', 'sort', 'active', 'deleted_at', 'created_at']);
            restoredSummary.recordsRestored++;
          }
        }
        if (Array.isArray(tables.products)) {
          if (replacingFullOrders) db.run('DELETE FROM products');
          for (const row of tables.products) {
            upsertByCols('products', 'id', row, ['id', 'category_id', 'name', 'tagline', 'description', 'price_paise', 'image_url', 'perks', 'badge', 'colour', 'featured', 'active', 'is_bundle', 'sort', 'deleted_at', 'created_at', 'updated_at']);
            restoredSummary.recordsRestored++;
          }
        }
        if (Array.isArray(tables.product_rewards)) {
          db.run('DELETE FROM product_rewards');
          for (const row of tables.product_rewards) {
            upsertByCols('product_rewards', 'id', row, ['id', 'product_id', 'label', 'command', 'sort']);
            restoredSummary.recordsRestored++;
          }
        }
        if (Array.isArray(tables.coupons)) {
          if (replacingFullOrders) db.run('DELETE FROM coupons');
          for (const row of tables.coupons) {
            upsertByCols('coupons', 'id', row, ['id', 'code', 'discount_type', 'discount_value', 'min_purchase_paise', 'max_uses', 'per_customer_limit', 'used_count', 'active', 'expires_at', 'note', 'deleted_at', 'created_at', 'updated_at']);
            restoredSummary.recordsRestored++;
          }
        }
      }

      if (replacingCustomers && Array.isArray(tables.customers)) {
        for (const row of tables.customers) {
          upsertByCols('customers', 'id', row, ['id', 'discord_id', 'discord_username', 'discord_name', 'discord_avatar', 'mc_username', 'mc_username_lc', 'mc_linked_at', 'email', 'email_lc', 'email_verified', 'email_verified_at', 'email_prefs', 'accent_color', 'balance_paise', 'bg_animation', 'totp_enabled', 'created_at', 'last_login'], {
            bg_animation: 1, totp_enabled: 0, balance_paise: 0, email_verified: 0, email_prefs: '{}',
          });
          restoredSummary.recordsRestored++;
        }
      }

      if (replacingFullOrders) {
        for (const row of (tables.orders || [])) {
          upsertByCols('orders', 'id', row, ['id', 'public_id', 'kind', 'customer_id', 'discord_username', 'mc_username', 'product_id', 'product_name', 'is_bundle', 'snapshot', 'quantity', 'amount_paise', 'subtotal_paise', 'discount_paise', 'coupon_code', 'payment_status', 'delivery_status', 'idem_key', 'note', 'created_by', 'created_at'], {
            subtotal_paise: row.subtotal_paise ?? row.amount_paise ?? 0, discount_paise: row.discount_paise ?? 0,
          });
          restoredSummary.recordsRestored++;
        }
        for (const row of (tables.order_items || [])) {
          upsertByCols('order_items', 'id', row, ['id', 'order_id', 'product_id', 'name', 'unit_price_paise', 'quantity']);
          restoredSummary.recordsRestored++;
        }
        for (const row of (tables.delivery_tasks || [])) {
          upsertByCols('delivery_tasks', 'id', row, ['id', 'order_id', 'label', 'command', 'status', 'available_at', 'fetched_at', 'received_at', 'delivered_at', 'fetch_count', 'fail_reason', 'created_at', 'updated_at']);
          restoredSummary.recordsRestored++;
        }
        for (const row of (tables.deposits || [])) {
          upsertByCols('deposits', 'id', row, ['id', 'public_id', 'customer_id', 'amount_paise', 'pay_amount_paise', 'main_transaction_id', 'status', 'upi_id', 'payment_link', 'qr_data', 'expires_at', 'started_at', 'credited', 'credited_at', 'last_checked_at', 'last_error', 'created_at']);
          restoredSummary.recordsRestored++;
        }
        for (const row of (tables.wallet_transactions || [])) {
          upsertByCols('wallet_transactions', 'id', row, ['id', 'customer_id', 'type', 'amount_paise', 'balance_after_paise', 'ref_type', 'ref_id', 'note', 'created_at']);
          restoredSummary.recordsRestored++;
        }
        for (const row of (tables.coupon_usages || [])) {
          upsertByCols('coupon_usages', 'id', row, ['id', 'coupon_id', 'customer_id', 'order_public_id', 'subtotal_paise', 'discount_paise', 'final_paise', 'created_at']);
          restoredSummary.recordsRestored++;
        }
        for (const row of (tables.gift_cards || [])) {
          upsertByCols('gift_cards', 'id', row, ['id', 'public_id', 'code_hash', 'code_hint', 'amount_paise', 'status', 'expires_at', 'note', 'created_by', 'redeemed_by_customer_id', 'redeemed_at', 'created_at']);
          restoredSummary.recordsRestored++;
        }
      }

      // Fault-injection point guarded strictly by test environment for verifying atomic rollback (TEST F)
      if (_testSimulateFailure && process.env.MANGO_BACKUP_TEST_MODE === '1') {
        throw new HttpError(500, 'simulated_restore_failure', 'Simulated mid-restore failure triggered rollback verification.');
      }

      // Mandatory post-restore database integrity & FK checks inside transaction
      const ic = db.get('PRAGMA integrity_check');
      if (!ic || ic.integrity_check !== 'ok') {
        throw new HttpError(500, 'integrity_check_failed', 'Database integrity check failed after restore.');
      }
      const fkErrs = db.all('PRAGMA foreign_key_check');
      if (fkErrs && fkErrs.length) {
        throw new HttpError(400, 'foreign_key_violation', 'Restore would leave orphaned foreign key relationships; rolled back safely.');
      }
    });

    // Step 4: Stage and atomically replace selected upload files (with rollback if any write fails)
    if (selectedSet.has('uploaded_files')) {
      fs.mkdirSync(UPLOADS_DIR, { recursive: true, mode: 0o755 });
      try {
        for (const [entryName, fbuf] of files.entries()) {
          if (!entryName.startsWith('uploads/')) continue;
          const fname = entryName.slice('uploads/'.length);
          const dest = path.join(UPLOADS_DIR, fname);
          const tmp = path.join(BACKUP_STAGING_DIR, `up-${crypto.randomBytes(4).toString('hex')}-${fname}`);
          if (fs.existsSync(dest)) {
            restoredUploadsRollback.push({ dest, prevBuf: fs.readFileSync(dest) });
          } else {
            addedUploadsRollback.push(dest);
          }
          fs.writeFileSync(tmp, fbuf, { mode: 0o644 });
          fs.renameSync(tmp, dest);
          restoredSummary.uploadsRestored++;
        }
      } catch (fileErr) {
        for (const item of restoredUploadsRollback) { try { fs.writeFileSync(item.dest, item.prevBuf, { mode: 0o644 }); } catch (_) {} }
        for (const added of addedUploadsRollback) { try { if (fs.existsSync(added)) fs.unlinkSync(added); } catch (_) {} }
        throw fileErr;
      }
    }

    if (stagedFileToDelete) {
      try { if (fs.existsSync(stagedFileToDelete)) fs.unlinkSync(stagedFileToDelete); } catch (_) {}
      db.run('DELETE FROM restore_previews WHERE token = ?', previewToken);
    }

    try { require('./mcstatus').clearCache(); } catch (_) {}
    S.audit(adminEmail, 'backup.restore', {
      source: manifest.backupId || 'zip-upload',
      preRestoreBackupId: preRestoreBackup.backup.id,
      summary: restoredSummary,
      websiteVersionPreserved: APP_VERSION,
      schemaVersionPreserved: getSchemaVersion(),
    }, req);

    return {
      ok: true,
      restored: restoredSummary,
      preRestoreBackupId: preRestoreBackup.backup.id,
      versions: getVersionInfo(),
    };
  } catch (err) {
    S.audit(adminEmail, 'backup.restore_failed', {
      error: String(err.message || err),
      preRestoreBackupId: preRestoreBackup && preRestoreBackup.backup ? preRestoreBackup.backup.id : null,
      rolledBack: true,
    }, req);
    throw err;
  } finally {
    restoreLock = false;
  }
}

/* ---------- Automatic Daily / Pre-Deploy Queue & Scheduler ---------- */
let schedulerBusy = false;

async function runQueuedJob(jobId, kind, adminEmail = 'scheduler') {
  const row = db.get('SELECT * FROM backup_jobs WHERE job_id = ?', jobId);
  const attempts = (row ? row.attempts : 0) + 1;
  db.run("UPDATE backup_jobs SET status = 'RUNNING', attempts = ?, started_at = ? WHERE job_id = ?", attempts, Date.now(), jobId);
  try {
    const res = await createBackupSnapshot({ kind, adminEmail, notes: `Automated ${kind} job ${jobId}` });
    db.run("UPDATE backup_jobs SET status = 'COMPLETED', backup_id = ?, finished_at = ?, last_error = '' WHERE job_id = ?", res.backup.id, Date.now(), jobId);
    return { ok: true, backup: res.backup };
  } catch (e) {
    const errMsg = String((e && e.message) || 'Backup job failed').slice(0, 300);
    const maxAttempts = (row && row.max_attempts) || 3;
    const nextStatus = attempts < maxAttempts ? 'QUEUED' : 'FAILED';
    const backoffMs = Math.min(30 * 60 * 1000, attempts * 60 * 1000);
    db.run('UPDATE backup_jobs SET status = ?, last_error = ?, scheduled_for = ?, finished_at = ? WHERE job_id = ?',
      nextStatus, errMsg, Date.now() + backoffMs, nextStatus === 'FAILED' ? Date.now() : null, jobId);

    if (nextStatus === 'FAILED') {
      try {
        await require('./notifications').dispatch('system.health_alert', {
          title: `Automatic Backup Failed (${kind})`,
          description: `Job ${jobId} failed after ${attempts} attempts: ${errMsg}`,
          dedupKey: `bkp.fail:${jobId}`,
        });
      } catch (_) {}
    }
    return { ok: false, error: errMsg, status: nextStatus };
  }
}

async function runBackupSchedulerTick(now = Date.now()) {
  if (schedulerBusy) return { skipped: true, reason: 'busy' };
  schedulerBusy = true;
  try {
    const cfg = getBackupSettings();
    if (!cfg.autoBackup) return { skipped: true, reason: 'auto_backup_disabled' };

    // Process due queued/retry jobs first
    const dueJob = db.get("SELECT * FROM backup_jobs WHERE status = 'QUEUED' AND scheduled_for <= ? ORDER BY created_at LIMIT 1", now);
    if (dueJob) {
      return await runQueuedJob(dueJob.job_id, dueJob.kind, 'scheduler');
    }

    // Check daily backup schedule (only create if last AUTO_DAILY is older than 24h; avoids noisy boot-time duplicate right after a manual test)
    if (cfg.dailyBackup) {
      const lastDaily = S.getInt('backup_last_daily_at', 0);
      const dailyCount = db.get("SELECT COUNT(*) AS n FROM backups WHERE kind = 'AUTO_DAILY'").n;
      let bootAt = S.getInt('backup_scheduler_boot_at', 0);
      if (!bootAt) {
        bootAt = Date.now();
        S.setSetting('backup_scheduler_boot_at', String(bootAt));
      }
      const shouldRunDaily = lastDaily > 0 ? (now - lastDaily >= 24 * 60 * 60 * 1000) : (dailyCount === 0 && (now - bootAt >= 15 * 60 * 1000));

      if (shouldRunDaily) {
        const jobId = `BJOB-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        db.run("INSERT INTO backup_jobs(job_id,kind,status,attempts,max_attempts,scheduled_for,created_at) VALUES (?,?,?,?,?,?,?)",
          jobId, 'AUTO_DAILY', 'QUEUED', 0, 3, now, now);
        return await runQueuedJob(jobId, 'AUTO_DAILY', 'scheduler');
      }
    }
    return { action: 'none' };
  } finally {
    schedulerBusy = false;
  }
}

function listBackupJobs(limit = 20) {
  return db.all('SELECT * FROM backup_jobs ORDER BY created_at DESC, id DESC LIMIT ?', limit);
}

function getOverview() {
  const storage = Storage.getStorageStatus();
  const settings = getBackupSettings();
  const backups = listBackups(50);
  const jobs = listBackupJobs(15);
  const versions = getVersionInfo();
  return {
    systemName: 'Mango SMP Backup Manager',
    versions,
    settings,
    storage,
    backups,
    jobs,
    categories: SUPPORTED_CATEGORIES,
    sensitiveCategories: [...SENSITIVE_CATEGORIES],
    stats: {
      totalBackups: backups.length,
      verifiedBackups: backups.filter((b) => b.verificationStatus === 'VERIFIED').length,
      totalBytes: backups.reduce((s, b) => s + (b.sizeBytes || 0), 0),
      lastBackupAt: backups.length ? backups[0].createdAt : null,
      lastAutoSaveAt: settings.lastAutoSaveAt,
    },
  };
}

module.exports = {
  APP_VERSION,
  WEBSITE_MAJOR,
  BACKUP_FORMAT_VERSION,
  FEATURE_CONFIG_VERSION,
  SUPPORTED_CATEGORIES,
  SENSITIVE_CATEGORIES,
  getVersionInfo,
  getBackupSettings,
  updateBackupSettings,
  triggerAutoSave,
  createBackupSnapshot,
  verifyStoredBackup,
  verifyZipBufferIntegrity,
  getBackupZipBuffer,
  deleteBackup,
  listBackups,
  listBackupJobs,
  inspectUploadedZip,
  executeRestore,
  runBackupSchedulerTick,
  pruneExpiredBackups,
  getOverview,
};
