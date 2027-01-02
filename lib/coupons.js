'use strict';
// Coupons & discounts: validation, server-side math, atomic usage enforcement, and admin CRUD.
const db = require('./db');
const S = require('./secure');
const { formatPaise } = require('./money');
const { HttpError } = S;

const CODE_RE = /^[A-Z0-9_-]{2,32}$/;

function cleanCode(raw) {
  const s = S.cleanStr(raw, 32, { allowEmpty: false, name: 'Coupon code' }).toUpperCase();
  if (!CODE_RE.test(s)) throw new HttpError(400, 'invalid_coupon_code', 'Coupon code must be 2-32 letters, numbers, dashes or underscores.');
  return s;
}

function couponView(c) {
  const now = Date.now();
  const expired = !!(c.expires_at && c.expires_at <= now);
  return {
    id: c.id,
    code: c.code,
    discountType: c.discount_type,
    discountValue: c.discount_value,
    minPurchasePaise: c.min_purchase_paise,
    maxUses: c.max_uses,
    perCustomerLimit: c.per_customer_limit,
    usedCount: c.used_count,
    active: !!c.active,
    expired,
    expiresAt: c.expires_at,
    note: c.note,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  };
}

function evaluateCoupon(rawCode, customerId, subtotalPaise) {
  const code = cleanCode(rawCode);
  const c = db.get('SELECT * FROM coupons WHERE code = ? AND deleted_at IS NULL', code);
  if (!c) throw new HttpError(404, 'invalid_coupon', 'Invalid coupon code.');
  if (!c.active) throw new HttpError(400, 'coupon_inactive', 'This coupon is not active.');
  const now = Date.now();
  if (c.expires_at && c.expires_at <= now) throw new HttpError(400, 'coupon_expired', 'This coupon has expired.');
  if (c.max_uses !== null && c.used_count >= c.max_uses) throw new HttpError(409, 'coupon_limit_reached', 'This coupon has reached its maximum usage limit.');
  if (customerId && c.per_customer_limit !== null) {
    const usedByMe = db.get('SELECT COUNT(*) AS n FROM coupon_usages WHERE coupon_id = ? AND customer_id = ?', c.id, customerId).n;
    if (usedByMe >= c.per_customer_limit) throw new HttpError(409, 'coupon_customer_limit', 'You have reached your usage limit for this coupon.');
  }
  if (subtotalPaise < c.min_purchase_paise) {
    throw new HttpError(400, 'min_purchase_not_met', `Minimum purchase of ₹${formatPaise(c.min_purchase_paise)} is required for this coupon.`);
  }
  let discountPaise = c.discount_type === 'PERCENT'
    ? Math.floor((subtotalPaise * c.discount_value) / 100)
    : c.discount_value;
  discountPaise = Math.max(0, Math.min(subtotalPaise, discountPaise));
  const finalPaise = subtotalPaise - discountPaise;
  return { coupon: c, code: c.code, subtotalPaise, discountPaise, finalPaise };
}

/** MUST run inside db.tx(). Enforces max_uses and per_customer_limit atomically. */
function consumeCoupon(rawCode, customerId, subtotalPaise, orderPublicId) {
  const res = evaluateCoupon(rawCode, customerId, subtotalPaise);
  const now = Date.now();
  const upd = db.run(
    'UPDATE coupons SET used_count = used_count + 1, updated_at = ? WHERE id = ? AND active = 1 AND deleted_at IS NULL AND (max_uses IS NULL OR used_count < max_uses)',
    now, res.coupon.id,
  );
  if (upd.changes !== 1) throw new HttpError(409, 'coupon_limit_reached', 'This coupon is no longer available.');
  db.run(
    'INSERT INTO coupon_usages(coupon_id,customer_id,order_public_id,subtotal_paise,discount_paise,final_paise,created_at) VALUES (?,?,?,?,?,?,?)',
    res.coupon.id, customerId, orderPublicId, res.subtotalPaise, res.discountPaise, res.finalPaise, now,
  );
  return res;
}

function listAdminCoupons() {
  return db.all('SELECT * FROM coupons WHERE deleted_at IS NULL ORDER BY id DESC').map(couponView);
}

function getAdminCouponUsage(couponId) {
  const c = db.get('SELECT * FROM coupons WHERE id = ? AND deleted_at IS NULL', couponId);
  if (!c) throw new HttpError(404, 'not_found', 'Coupon not found.');
  const usages = db.all(`
    SELECT u.*, c.mc_username, c.discord_username
    FROM coupon_usages u
    LEFT JOIN customers c ON c.id = u.customer_id
    WHERE u.coupon_id = ?
    ORDER BY u.created_at DESC, u.id DESC
    LIMIT 200
  `, couponId).map((u) => ({
    id: u.id,
    orderId: u.order_public_id,
    customerId: u.customer_id,
    customer: u.mc_username || u.discord_username || ('Customer #' + u.customer_id),
    subtotalPaise: u.subtotal_paise,
    discountPaise: u.discount_paise,
    finalPaise: u.final_paise,
    createdAt: u.created_at,
  }));
  return { coupon: couponView(c), usages };
}

function parseCouponInput(b, parsePaise) {
  const code = cleanCode(b.code);
  const type = String(b.discountType || '').toUpperCase();
  if (!['PERCENT', 'FIXED'].includes(type)) throw new HttpError(400, 'invalid_input', 'Discount type must be PERCENT or FIXED.');
  let value;
  if (type === 'PERCENT') {
    const pct = Number(b.discountValue);
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw new HttpError(400, 'invalid_amount', 'Percentage discount must be a whole number from 1 to 100.');
    value = pct;
  } else {
    value = parsePaise(b.discountValue);
    if (value < 1) throw new HttpError(400, 'invalid_amount', 'Fixed discount must be above ₹0.');
  }
  const minPurchasePaise = b.minPurchase === undefined || b.minPurchase === null || b.minPurchase === '' ? 0 : parsePaise(b.minPurchase);
  const optPosInt = (v, name) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 1000000) throw new HttpError(400, 'invalid_input', `${name} must be a positive whole number.`);
    return n;
  };
  const maxUses = optPosInt(b.maxUses, 'Max total uses');
  const perCustomerLimit = optPosInt(b.perCustomerLimit, 'Per-customer limit');
  let expiresAt = null;
  if (b.expiresAt !== undefined && b.expiresAt !== null && b.expiresAt !== '') {
    const t = Number(b.expiresAt);
    if (!Number.isFinite(t) || t < 0) throw new HttpError(400, 'invalid_time', 'Invalid expiry date.');
    expiresAt = Math.round(t);
  }
  const active = b.active === undefined ? 1 : (b.active === true || b.active === 1 || b.active === '1' || b.active === 'true' ? 1 : 0);
  const note = S.cleanStr(b.note, 200);
  return { code, type, value, minPurchasePaise, maxUses, perCustomerLimit, expiresAt, active, note };
}

function createCoupon(b, parsePaise, adminEmail, req) {
  const c = parseCouponInput(b, parsePaise);
  const now = Date.now();
  try {
    const id = db.run(
      'INSERT INTO coupons(code,discount_type,discount_value,min_purchase_paise,max_uses,per_customer_limit,active,expires_at,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      c.code, c.type, c.value, c.minPurchasePaise, c.maxUses, c.perCustomerLimit, c.active, c.expiresAt, c.note, now, now,
    ).lastInsertRowid;
    S.audit(adminEmail, 'coupon.create', { id, code: c.code }, req);
    return couponView(db.get('SELECT * FROM coupons WHERE id = ?', id));
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) throw new HttpError(409, 'duplicate_code', 'A coupon with this code already exists.');
    throw e;
  }
}

function updateCoupon(id, b, parsePaise, adminEmail, req) {
  const cur = db.get('SELECT * FROM coupons WHERE id = ? AND deleted_at IS NULL', id);
  if (!cur) throw new HttpError(404, 'not_found', 'Coupon not found.');
  const c = parseCouponInput(b, parsePaise);
  try {
    db.run(
      'UPDATE coupons SET code=?,discount_type=?,discount_value=?,min_purchase_paise=?,max_uses=?,per_customer_limit=?,active=?,expires_at=?,note=?,updated_at=? WHERE id=?',
      c.code, c.type, c.value, c.minPurchasePaise, c.maxUses, c.perCustomerLimit, c.active, c.expiresAt, c.note, Date.now(), id,
    );
    S.audit(adminEmail, 'coupon.update', { id, code: c.code, active: !!c.active }, req);
    return couponView(db.get('SELECT * FROM coupons WHERE id = ?', id));
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) throw new HttpError(409, 'duplicate_code', 'Another coupon already uses this code.');
    throw e;
  }
}

function deleteCoupon(id, adminEmail, req) {
  const cur = db.get('SELECT * FROM coupons WHERE id = ? AND deleted_at IS NULL', id);
  if (!cur) throw new HttpError(404, 'not_found', 'Coupon not found.');
  const now = Date.now();
  db.run('UPDATE coupons SET deleted_at = ?, active = 0, code = ?, updated_at = ? WHERE id = ?', now, `${cur.code}#del-${id}-${now}`, now, id);
  S.audit(adminEmail, 'coupon.delete', { id, code: cur.code }, req);
}

module.exports = {
  cleanCode,
  couponView,
  evaluateCoupon,
  consumeCoupon,
  listAdminCoupons,
  getAdminCouponUsage,
  createCoupon,
  updateCoupon,
  deleteCoupon,
};
