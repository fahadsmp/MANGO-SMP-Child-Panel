'use strict';
// Gift cards: hashed secret codes, batch generation, admin status controls, and atomic wallet redemption.
const crypto = require('crypto');
const db = require('./db');
const S = require('./secure');
const W = require('./wallet');
const { HttpError } = S;

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRawCode() {
  const seg = () => Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(0, ALPHABET.length)]).join('');
  return `MANGO-${seg()}-${seg()}-${seg()}`;
}

function normalizeCode(raw) {
  const s = S.cleanStr(raw, 64, { allowEmpty: false, name: 'Gift card code' }).toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9-]{6,64}$/.test(s)) throw new HttpError(400, 'invalid_gift_card', 'Invalid gift card code format.');
  return s;
}

function newPublicId() {
  for (let i = 0; i < 6; i++) {
    const id = 'GC-' + crypto.randomBytes(4).toString('hex').toUpperCase();
    if (!db.get('SELECT 1 FROM gift_cards WHERE public_id = ?', id)) return id;
  }
  throw new HttpError(500, 'id_collision', 'Could not allocate gift card ID.');
}

function cardView(g) {
  const now = Date.now();
  const expired = g.status !== 'REDEEMED' && g.status !== 'REVOKED' && !!(g.expires_at && g.expires_at <= now);
  return {
    id: g.public_id,
    codeHint: g.code_hint,
    amountPaise: g.amount_paise,
    status: expired ? 'EXPIRED' : g.status,
    rawStatus: g.status,
    expired,
    expiresAt: g.expires_at,
    note: g.note,
    createdBy: g.created_by,
    redeemedBy: g.redeemer_mc || g.redeemer_discord || (g.redeemed_by_customer_id ? 'Customer #' + g.redeemed_by_customer_id : null),
    redeemedAt: g.redeemed_at,
    createdAt: g.created_at,
  };
}

function generateCards({ amountPaise, count = 1, expiresAt = null, note = '' }, adminEmail, req) {
  if (!Number.isInteger(amountPaise) || amountPaise < 100 || amountPaise > 10000000) {
    throw new HttpError(400, 'invalid_amount', 'Gift card value must be between ₹1.00 and ₹1,00,000.00.');
  }
  count = parseInt(count, 10);
  if (!Number.isInteger(count) || count < 1 || count > 50) {
    throw new HttpError(400, 'invalid_input', 'Generate between 1 and 50 gift cards at once.');
  }
  let exp = null;
  if (expiresAt !== undefined && expiresAt !== null && expiresAt !== '') {
    exp = Number(expiresAt);
    if (!Number.isFinite(exp) || exp < 0) throw new HttpError(400, 'invalid_time', 'Invalid expiry date.');
    exp = Math.round(exp);
  }
  const cleanNote = S.cleanStr(note, 200);
  const now = Date.now();

  const generated = db.tx(() => {
    const out = [];
    for (let i = 0; i < count; i++) {
      let rawCode; let hash; let tries = 0;
      for (;;) {
        rawCode = generateRawCode();
        hash = S.sha256(rawCode);
        if (!db.get('SELECT 1 FROM gift_cards WHERE code_hash = ?', hash)) break;
        if (++tries > 8) throw new HttpError(500, 'id_collision', 'Could not generate unique code.');
      }
      const publicId = newPublicId();
      const hint = '••••-' + rawCode.slice(-4);
      db.run(
        'INSERT INTO gift_cards(public_id,code_hash,code_hint,amount_paise,status,expires_at,note,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        publicId, hash, hint, amountPaise, 'ACTIVE', exp, cleanNote, adminEmail, now,
      );
      out.push({ id: publicId, code: rawCode, codeHint: hint, amountPaise, expiresAt: exp });
    }
    return out;
  });

  S.audit(adminEmail, 'giftcard.generate', { count, amountPaise, ids: generated.map((x) => x.id) }, req);
  return generated;
}

function listAdminCards(statusFilter = '') {
  const rows = db.all(`
    SELECT g.*, c.mc_username AS redeemer_mc, c.discord_username AS redeemer_discord
    FROM gift_cards g
    LEFT JOIN customers c ON c.id = g.redeemed_by_customer_id
    ORDER BY g.id DESC
    LIMIT 300
  `).map(cardView);
  if (statusFilter && /^[A-Z]+$/.test(statusFilter)) return rows.filter((x) => x.status === statusFilter);
  return rows;
}

function setCardStatus(publicId, nextStatus, adminEmail, req) {
  if (!['ACTIVE', 'INACTIVE', 'REVOKED'].includes(nextStatus)) throw new HttpError(400, 'invalid_status', 'Invalid gift card status.');
  const id = S.cleanStr(publicId, 30, { allowEmpty: false });
  const card = db.get('SELECT * FROM gift_cards WHERE public_id = ?', id);
  if (!card) throw new HttpError(404, 'not_found', 'Gift card not found.');
  if (card.status === 'REDEEMED') throw new HttpError(409, 'already_redeemed', 'Redeemed gift cards cannot be changed.');
  if (card.status === 'REVOKED') throw new HttpError(409, 'already_revoked', 'Revoked gift cards cannot be reactivated.');
  db.run('UPDATE gift_cards SET status = ? WHERE id = ? AND status NOT IN (\'REDEEMED\',\'REVOKED\')', nextStatus, card.id);
  S.audit(adminEmail, 'giftcard.' + nextStatus.toLowerCase(), { publicId: card.public_id }, req);
  return cardView(db.get('SELECT g.*, c.mc_username AS redeemer_mc, c.discord_username AS redeemer_discord FROM gift_cards g LEFT JOIN customers c ON c.id = g.redeemed_by_customer_id WHERE g.id = ?', card.id));
}

function redeemCard(customerId, rawCode, req) {
  const code = normalizeCode(rawCode);
  const hash = S.sha256(code);
  const now = Date.now();

  const out = db.tx(() => {
    const card = db.get('SELECT * FROM gift_cards WHERE code_hash = ?', hash);
    if (!card) throw new HttpError(404, 'invalid_gift_card', 'Invalid gift card code.');
    if (card.status === 'REVOKED') throw new HttpError(409, 'gift_card_revoked', 'This gift card has been revoked.');
    if (card.status === 'INACTIVE') throw new HttpError(409, 'gift_card_inactive', 'This gift card is currently inactive.');
    if (card.status === 'REDEEMED' || card.redeemed_at !== null) throw new HttpError(409, 'gift_card_used', 'This gift card has already been redeemed.');
    if (card.expires_at && card.expires_at <= now) throw new HttpError(400, 'gift_card_expired', 'This gift card has expired.');

    const claim = db.run(
      'UPDATE gift_cards SET status = \'REDEEMED\', redeemed_by_customer_id = ?, redeemed_at = ? WHERE id = ? AND status = \'ACTIVE\' AND redeemed_at IS NULL',
      customerId, now, card.id,
    );
    if (claim.changes !== 1) throw new HttpError(409, 'gift_card_used', 'This gift card has already been redeemed.');

    const balancePaise = W.addLedger({
      customerId,
      type: 'GIFT_CARD',
      amount: card.amount_paise,
      refType: 'gift_card',
      refId: card.public_id,
      note: 'Gift card ' + card.code_hint,
    });
    return { id: card.public_id, codeHint: card.code_hint, amountPaise: card.amount_paise, redeemedAt: now, balancePaise };
  });

  S.audit('customer:' + customerId, 'giftcard.redeem', { publicId: out.id, amountPaise: out.amountPaise }, req);
  return out;
}

function listCustomerRedemptions(customerId) {
  return db.all(
    'SELECT public_id AS id, code_hint AS codeHint, amount_paise AS amountPaise, redeemed_at AS redeemedAt FROM gift_cards WHERE redeemed_by_customer_id = ? ORDER BY redeemed_at DESC LIMIT 100',
    customerId,
  );
}

module.exports = {
  generateCards,
  listAdminCards,
  setCardStatus,
  redeemCard,
  listCustomerRedemptions,
};
