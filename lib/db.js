'use strict';
// SQLite access. Uses better-sqlite3 (declared dependency); falls back to Node's built-in
// node:sqlite (Node 22.5+) so the panel still boots if the native module could not be built.
const { DB_FILE } = require('./paths');
const fs = require('fs');

function open(file) {
  try {
    const B = require('better-sqlite3');
    return { d: new B(file), name: 'better-sqlite3' };
  } catch (e) {
    try {
      const { DatabaseSync } = require('node:sqlite');
      return { d: new DatabaseSync(file), name: 'node:sqlite' };
    } catch (e2) {
      throw new Error('No SQLite driver available. Run `npm install` (better-sqlite3). ' + e.message);
    }
  }
}

const { d: raw, name: driver } = open(DB_FILE);
try { fs.chmodSync(DB_FILE, 0o600); } catch (_) { /* ignore */ }
raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) { s = raw.prepare(sql); cache.set(sql, s); }
  return s;
}
const norm = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
const run = (sql, ...p) => stmt(sql).run(...norm(p));
const get = (sql, ...p) => stmt(sql).get(...norm(p));
const all = (sql, ...p) => stmt(sql).all(...norm(p));
const exec = (sql) => raw.exec(sql);

let depth = 0;
/** Run fn inside BEGIN IMMEDIATE ... COMMIT (re-entrant). Throws roll everything back. */
function tx(fn) {
  if (depth > 0) return fn();
  raw.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    raw.exec('COMMIT');
    return r;
  } catch (e) {
    try { raw.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
    throw e;
  } finally { depth--; }
}

const MIGRATIONS = [
`
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, is_secret INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
CREATE TABLE admin (
  id INTEGER PRIMARY KEY CHECK (id = 1), email TEXT NOT NULL, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  discord_id TEXT UNIQUE, discord_username TEXT, discord_name TEXT, discord_avatar TEXT,
  mc_username TEXT, mc_username_lc TEXT UNIQUE, mc_linked_at INTEGER,
  accent_color TEXT,
  balance_paise INTEGER NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
  created_at INTEGER NOT NULL, last_login INTEGER
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('customer','admin')), user_id INTEGER,
  csrf TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, ip TEXT, ua TEXT
);
CREATE INDEX idx_sessions_user ON sessions(kind, user_id);
CREATE TABLE oauth_states (state TEXT PRIMARY KEY, session_id TEXT NOT NULL, link INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL);
CREATE TABLE server (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  server_uid TEXT NOT NULL, name TEXT, api_key_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','REVOKED')),
  paired_at INTEGER NOT NULL, revoked_at INTEGER, last_seen_at INTEGER, last_poll_at INTEGER, plugin_version TEXT
);
CREATE TABLE pairing_codes (code_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, used_at INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE categories (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, deleted_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE products (
  id INTEGER PRIMARY KEY, category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL, tagline TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
  price_paise INTEGER NOT NULL CHECK (price_paise >= 0), image_url TEXT NOT NULL DEFAULT '',
  perks TEXT NOT NULL DEFAULT '[]', badge TEXT NOT NULL DEFAULT '', colour TEXT NOT NULL DEFAULT '',
  featured INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, is_bundle INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX idx_products_cat ON products(category_id);
CREATE TABLE product_rewards (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  label TEXT NOT NULL, command TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_rewards_product ON product_rewards(product_id);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY, public_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('PURCHASE','GIVEAWAY','MANUAL','CUSTOM')),
  customer_id INTEGER REFERENCES customers(id), discord_username TEXT, mc_username TEXT NOT NULL,
  product_id INTEGER, product_name TEXT NOT NULL, is_bundle INTEGER NOT NULL DEFAULT 0, snapshot TEXT NOT NULL DEFAULT '{}',
  quantity INTEGER NOT NULL DEFAULT 1, amount_paise INTEGER NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL CHECK (payment_status IN ('PAID','NOT_APPLICABLE')),
  delivery_status TEXT NOT NULL DEFAULT 'PENDING', idem_key TEXT, note TEXT, created_by TEXT, created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_orders_idem ON orders(customer_id, idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX idx_orders_customer ON orders(customer_id, created_at);
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), product_id INTEGER, name TEXT NOT NULL,
  unit_price_paise INTEGER NOT NULL, quantity INTEGER NOT NULL
);
CREATE TABLE delivery_tasks (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), label TEXT NOT NULL, command TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','FETCHED','RECEIVED','DELIVERED','FAILED','CANCELLED')),
  available_at INTEGER NOT NULL, fetched_at INTEGER, received_at INTEGER, delivered_at INTEGER, fetch_count INTEGER NOT NULL DEFAULT 0,
  fail_reason TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX idx_tasks_status ON delivery_tasks(status, available_at);
CREATE INDEX idx_tasks_order ON delivery_tasks(order_id);
CREATE TABLE delivery_tokens (
  token TEXT PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES delivery_tasks(id), server_uid TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('CONFIRM','SUCCESS')), expires_at INTEGER NOT NULL, used_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_tokens_task ON delivery_tokens(task_id);
CREATE TABLE deposits (
  id INTEGER PRIMARY KEY, public_id TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL REFERENCES customers(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0), pay_amount_paise INTEGER,
  main_transaction_id TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED','PENDING','SUCCESS','EXPIRED','FAILED')),
  upi_id TEXT, payment_link TEXT, qr_data TEXT, expires_at INTEGER, started_at INTEGER,
  credited INTEGER NOT NULL DEFAULT 0, credited_at INTEGER, last_checked_at INTEGER, last_error TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX idx_deposits_customer ON deposits(customer_id, created_at);
CREATE TABLE wallet_transactions (
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL CHECK (type IN ('DEPOSIT','PURCHASE','ADJUSTMENT')),
  amount_paise INTEGER NOT NULL, balance_after_paise INTEGER NOT NULL,
  ref_type TEXT, ref_id TEXT, note TEXT, created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_wallet_ref ON wallet_transactions(type, ref_type, ref_id) WHERE ref_type IS NOT NULL;
CREATE INDEX idx_wallet_customer ON wallet_transactions(customer_id, created_at);
CREATE TABLE auth_challenges (
  id INTEGER PRIMARY KEY, token TEXT NOT NULL, username TEXT NOT NULL, username_lc TEXT NOT NULL,
  session_id TEXT NOT NULL, customer_id INTEGER REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','COMPLETED','EXPIRED','FAILED')),
  expires_at INTEGER NOT NULL, completed_at INTEGER, result_customer_id INTEGER, claimed INTEGER NOT NULL DEFAULT 0,
  fail_reason TEXT, created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_challenge_pending_token ON auth_challenges(token) WHERE status = 'PENDING';
CREATE INDEX idx_challenge_session ON auth_challenges(session_id);
CREATE TABLE audit_log (id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT, ip TEXT, created_at INTEGER NOT NULL);
CREATE INDEX idx_audit_time ON audit_log(created_at);
`,
// 2: customer two-factor authentication
`
ALTER TABLE customers ADD COLUMN totp_secret TEXT;
ALTER TABLE customers ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN totp_recovery TEXT;
ALTER TABLE sessions ADD COLUMN pending_user_id INTEGER;
ALTER TABLE sessions ADD COLUMN pending_until INTEGER;

`,
// 3: MANGO SMP community & CMS tables (news, vote sites, staff, rules)
`
CREATE TABLE news_posts (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Update',
  summary TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 1,
  author TEXT NOT NULL DEFAULT 'Staff',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_news_pub ON news_posts(published, pinned, created_at);
CREATE TABLE vote_sites (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  reward_text TEXT NOT NULL DEFAULT '',
  cooldown_hours INTEGER NOT NULL DEFAULT 24,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE staff_members (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  mc_username TEXT NOT NULL DEFAULT '',
  discord_tag TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  colour TEXT NOT NULL DEFAULT 'orange',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE server_rules (
  id INTEGER PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'General',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  punishment TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
`,
// 4: per-customer global background animation preference (default ON = 1)
`
ALTER TABLE customers ADD COLUMN bg_animation INTEGER NOT NULL DEFAULT 1;
`,
// 5: coupons, gift cards, order discount columns, and GIFT_CARD ledger type
`
CREATE TABLE coupons (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('PERCENT','FIXED')),
  discount_value INTEGER NOT NULL CHECK (discount_value > 0),
  min_purchase_paise INTEGER NOT NULL DEFAULT 0 CHECK (min_purchase_paise >= 0),
  max_uses INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
  per_customer_limit INTEGER CHECK (per_customer_limit IS NULL OR per_customer_limit > 0),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  active INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE coupon_usages (
  id INTEGER PRIMARY KEY,
  coupon_id INTEGER NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  order_public_id TEXT NOT NULL,
  subtotal_paise INTEGER NOT NULL,
  discount_paise INTEGER NOT NULL,
  final_paise INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_coupon_usages_coupon ON coupon_usages(coupon_id, created_at);
CREATE INDEX idx_coupon_usages_cust ON coupon_usages(coupon_id, customer_id);

CREATE TABLE gift_cards (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  code_hash TEXT NOT NULL UNIQUE,
  code_hint TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE','REDEEMED','REVOKED')),
  expires_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  redeemed_by_customer_id INTEGER REFERENCES customers(id),
  redeemed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_giftcards_status ON gift_cards(status, created_at);
CREATE INDEX idx_giftcards_redeemer ON gift_cards(redeemed_by_customer_id, redeemed_at);

ALTER TABLE orders ADD COLUMN subtotal_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN discount_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN coupon_code TEXT;
UPDATE orders SET subtotal_paise = amount_paise WHERE subtotal_paise = 0 AND amount_paise > 0;

CREATE TABLE wallet_transactions_new (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL CHECK (type IN ('DEPOSIT','PURCHASE','ADJUSTMENT','GIFT_CARD')),
  amount_paise INTEGER NOT NULL,
  balance_after_paise INTEGER NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  note TEXT,
  created_at INTEGER NOT NULL
);
INSERT INTO wallet_transactions_new(id,customer_id,type,amount_paise,balance_after_paise,ref_type,ref_id,note,created_at)
  SELECT id,customer_id,type,amount_paise,balance_after_paise,ref_type,ref_id,note,created_at FROM wallet_transactions;
DROP TABLE wallet_transactions;
ALTER TABLE wallet_transactions_new RENAME TO wallet_transactions;
CREATE UNIQUE INDEX uq_wallet_ref ON wallet_transactions(type, ref_type, ref_id) WHERE ref_type IS NOT NULL;
CREATE INDEX idx_wallet_customer ON wallet_transactions(customer_id, created_at);
`,
// 6: Discord webhook channel health, 90-day notification history, and maintenance subscribers
`
CREATE TABLE discord_notification_channels (
  channel_key TEXT PRIMARY KEY CHECK (channel_key IN ('maintenance','store','security','system')),
  enabled INTEGER NOT NULL DEFAULT 1,
  last_status TEXT NOT NULL DEFAULT 'IDLE' CHECK (last_status IN ('IDLE','PENDING','RETRYING','DELIVERED','FAILED')),
  last_retry_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  last_success_at INTEGER,
  last_failure_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE discord_notifications (
  id INTEGER PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  event_category TEXT NOT NULL CHECK (event_category IN ('MAINTENANCE','STORE','SECURITY','SYSTEM')),
  channel_key TEXT NOT NULL CHECK (channel_key IN ('maintenance','store','security','system')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','RETRYING','DELIVERED','FAILED','SKIPPED')),
  retry_count INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  error_message TEXT NOT NULL DEFAULT '',
  dedup_key TEXT,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_dnotif_created ON discord_notifications(created_at DESC);
CREATE INDEX idx_dnotif_filter ON discord_notifications(status, event_category, created_at DESC);
CREATE INDEX idx_dnotif_expires ON discord_notifications(expires_at);
CREATE INDEX idx_dnotif_dedup ON discord_notifications(dedup_key, created_at DESC) WHERE dedup_key IS NOT NULL;

CREATE TABLE maintenance_subscribers (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  email_lc TEXT NOT NULL UNIQUE,
  mc_username TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','UNSUBSCRIBED')),
  email_delivery_status TEXT NOT NULL DEFAULT 'SKIPPED',
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_msub_status ON maintenance_subscribers(status, created_at DESC);
`,
// 7: Enterprise maintenance activity timeline, subscriber unsubscribe tokens & Discord field, and admin role
`
ALTER TABLE admin ADD COLUMN role TEXT NOT NULL DEFAULT 'SUPER_ADMIN';
ALTER TABLE maintenance_subscribers ADD COLUMN discord_username TEXT NOT NULL DEFAULT '';
ALTER TABLE maintenance_subscribers ADD COLUMN unsubscribe_token TEXT;
ALTER TABLE maintenance_subscribers ADD COLUMN unsubscribed_at INTEGER;
CREATE UNIQUE INDEX uq_msub_unsub_tok ON maintenance_subscribers(unsubscribe_token) WHERE unsubscribe_token IS NOT NULL;

CREATE TABLE maintenance_activity (
  id INTEGER PRIMARY KEY,
  event_type TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'NORMAL',
  admin_email TEXT NOT NULL,
  description TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_mact_created ON maintenance_activity(created_at DESC);
CREATE INDEX idx_mact_type ON maintenance_activity(event_type, created_at DESC);
`,
// 8: Mango SMP Backup Manager (snapshots, history, restore previews, job queue)
`
CREATE TABLE backups (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('MANUAL','AUTO_DAILY','PRE_DEPLOY','PRE_RESTORE')),
  website_version TEXT NOT NULL DEFAULT '3.0.0',
  backup_format_version INTEGER NOT NULL DEFAULT 3,
  schema_version INTEGER NOT NULL DEFAULT 8,
  feature_version INTEGER NOT NULL DEFAULT 3,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_location TEXT NOT NULL DEFAULT 'LOCAL_STAGING' CHECK (storage_location IN ('PERSISTENT_DISK','LOCAL_STAGING','EXTERNAL_S3')),
  storage_path TEXT NOT NULL DEFAULT '',
  external_key TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED','FAILED','PARTIAL')),
  verification_status TEXT NOT NULL DEFAULT 'VERIFIED' CHECK (verification_status IN ('VERIFIED','FAILED','UNVERIFIED')),
  checksum_sha256 TEXT NOT NULL,
  manifest_json TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE INDEX idx_backups_created ON backups(created_at DESC);
CREATE INDEX idx_backups_kind ON backups(kind, created_at DESC);

CREATE TABLE restore_previews (
  token TEXT PRIMARY KEY,
  created_by TEXT NOT NULL,
  filename TEXT NOT NULL,
  zip_sha256 TEXT NOT NULL,
  preview_json TEXT NOT NULL,
  staged_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_rprev_exp ON restore_previews(expires_at);

CREATE TABLE backup_jobs (
  id INTEGER PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('MANUAL','AUTO_DAILY','PRE_DEPLOY','PRE_RESTORE')),
  status TEXT NOT NULL CHECK (status IN ('QUEUED','RUNNING','COMPLETED','FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  last_error TEXT NOT NULL DEFAULT '',
  backup_id TEXT,
  scheduled_for INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_bjobs_status ON backup_jobs(status, scheduled_for);
`,
  // 9: staff directory optional clickable profile link
  `
ALTER TABLE staff_members ADD COLUMN profile_url TEXT NOT NULL DEFAULT '';
`,
  // 10: Complete Advanced Email System (customer emails/prefs, hashed reset/verify tokens, templates, logs, persistent queue)
  `
ALTER TABLE customers ADD COLUMN email TEXT;
ALTER TABLE customers ADD COLUMN email_lc TEXT;
ALTER TABLE customers ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN email_verified_at INTEGER;
ALTER TABLE customers ADD COLUMN password_hash TEXT;
ALTER TABLE customers ADD COLUMN email_prefs TEXT NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX uq_customers_email_lc ON customers(email_lc) WHERE email_lc IS NOT NULL;

CREATE TABLE email_auth_tokens (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('EMAIL_VERIFY','CUSTOMER_PASSWORD_RESET','ADMIN_PASSWORD_RESET')),
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  target_email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_eat_exp ON email_auth_tokens(expires_at);

CREATE TABLE email_templates (
  template_key TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('ACCOUNT','STORE','MAINTENANCE','ADMIN','SYSTEM')),
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  subject TEXT NOT NULL,
  heading TEXT NOT NULL,
  body_template TEXT NOT NULL,
  cta_label TEXT NOT NULL DEFAULT '',
  cta_url TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  is_customized INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at INTEGER NOT NULL
);

CREATE TABLE email_logs (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  recipient TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('ACCOUNT','STORE','MAINTENANCE','ADMIN','SYSTEM','TEST')),
  event_type TEXT NOT NULL,
  template_key TEXT NOT NULL,
  subject TEXT NOT NULL,
  preview_text TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'resend',
  provider_msg_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('QUEUED','SENDING','SENT','DELIVERED','BOUNCED','FAILED','CANCELLED')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  failure_reason TEXT NOT NULL DEFAULT '',
  http_status INTEGER,
  dedup_key TEXT,
  customer_id INTEGER,
  order_public_id TEXT,
  queued_at INTEGER NOT NULL,
  sent_at INTEGER,
  delivered_at INTEGER,
  next_retry_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_elogs_created ON email_logs(created_at DESC);
CREATE INDEX idx_elogs_filter ON email_logs(status, category, created_at DESC);
CREATE INDEX idx_elogs_dedup ON email_logs(dedup_key, created_at DESC) WHERE dedup_key IS NOT NULL;

CREATE TABLE email_queue (
  id INTEGER PRIMARY KEY,
  log_id INTEGER NOT NULL UNIQUE REFERENCES email_logs(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('QUEUED','SENDING','RETRY_WAIT','COMPLETED','FAILED','CANCELLED')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  next_run_at INTEGER NOT NULL,
  locked_at INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_equeue_due ON email_queue(status, next_run_at);
`,
];

function migrate() {
  exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const done = new Set(all('SELECT version FROM schema_migrations').map((r) => r.version));
  MIGRATIONS.forEach((sql, i) => {
    const v = i + 1;
    if (done.has(v)) return;
    tx(() => { exec(sql); run('INSERT INTO schema_migrations(version, applied_at) VALUES (?,?)', v, Date.now()); });
  });
}
migrate();

module.exports = { run, get, all, exec, tx, driver, raw };
