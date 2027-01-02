'use strict';
// Where runtime data lives. No .env files: the data directory is created automatically.
// Optional override: `node server.js --data /var/data` (handy for a Render persistent disk).
const path = require('path');
const fs = require('fs');

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  if (i > -1 && process.argv[i + 1]) return process.argv[i + 1];
  const p = process.argv.find((a) => a.startsWith('--' + name + '='));
  return p ? p.split('=').slice(1).join('=') : undefined;
}

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.resolve(arg('data') || process.env.CHILD_PANEL_DATA || path.join(ROOT, 'data'));
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const BACKUPS_DIR = path.resolve(process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups'));
const BACKUP_STAGING_DIR = path.join(DATA_DIR, 'backup-staging');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(UPLOADS_DIR, { recursive: true, mode: 0o755 });
fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(BACKUP_STAGING_DIR, { recursive: true, mode: 0o700 });
try { fs.chmodSync(DATA_DIR, 0o700); fs.chmodSync(BACKUPS_DIR, 0o700); } catch (_) { /* windows */ }

module.exports = {
  ROOT,
  DATA_DIR,
  UPLOADS_DIR,
  BACKUPS_DIR,
  BACKUP_STAGING_DIR,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  DB_FILE: path.join(DATA_DIR, 'panel.db'),
  KEY_FILE: path.join(DATA_DIR, 'secret.key'),
  CONTRACT_FILE: path.join(DATA_DIR, 'contract.json'),
  PORT: parseInt(arg('port') || process.env.PORT || '3000', 10),
  arg,
};
