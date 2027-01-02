#!/usr/bin/env node
'use strict';
// Pre-deployment backup runner for Render build/release pipelines (`npm run predeploy:backup`).
// Honors `backup_pre_deploy` setting (default ON), safely exits 0 if database has not been set up yet.
const fs = require('fs');
const path = require('path');
const { DB_FILE } = require('../lib/paths');

(async () => {
  if (!fs.existsSync(DB_FILE)) {
    console.log('[predeploy-backup] No database present yet (fresh deploy); skipping.');
    process.exit(0);
  }
  const db = require('../lib/db');
  const S = require('../lib/secure');
  if (S.getSetting('setup_complete') !== '1') {
    console.log('[predeploy-backup] Panel setup not completed yet; skipping.');
    process.exit(0);
  }
  const Backup = require('../lib/backup');
  const cfg = Backup.getBackupSettings();
  if (!cfg.autoBackup || !cfg.preDeploy) {
    console.log('[predeploy-backup] Pre-deployment backup disabled in Settings → Save Data; skipping.');
    process.exit(0);
  }
  const res = await Backup.createBackupSnapshot({
    kind: 'PRE_DEPLOY',
    adminEmail: 'predeploy-hook',
    notes: `Pre-deployment snapshot before v${Backup.APP_VERSION} release`,
  });
  console.log(`[predeploy-backup] Created & verified ${res.backup.id} (${res.backup.sizeBytes} bytes, location=${res.backup.storageLocation})`);
  if (res.storageWarning) console.warn('[predeploy-backup] Warning:', res.storageWarning);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  process.exit(0);
})().catch((e) => {
  console.error('[predeploy-backup] Failed:', e && e.message ? e.message : e);
  process.exit(1);
});
