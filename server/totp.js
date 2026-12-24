'use strict';
// Free authenticator app login codes (TOTP, RFC 6238). No external service.
const crypto = require('crypto');

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PERIOD_MS = 30 * 1000;
const DIGITS = 6;

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function codeForCounter(secretBytes, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', secretBytes).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  return String(bin % (10 ** DIGITS)).padStart(DIGITS, '0');
}

function generateCode(secret, timeMs = Date.now()) {
  const counter = Math.floor(Number(timeMs) / PERIOD_MS);
  return codeForCounter(base32Decode(secret), counter);
}

// Accept the current code and one step on each side to allow small clock drift.
// Returns the matched counter so callers can reject a reused code.
function verify(secret, code, opts = {}) {
  const text = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(text)) return { ok: false, counter: null };
  const bytes = base32Decode(secret);
  if (!bytes.length) return { ok: false, counter: null };
  const timeMs = opts.now == null ? Date.now() : Number(opts.now);
  const base = Math.floor(timeMs / PERIOD_MS);
  const window = opts.window == null ? 1 : Math.min(2, Number(opts.window) || 0);
  for (let offset = -window; offset <= window; offset++) {
    const counter = base + offset;
    if (counter < 0) continue;
    const expected = codeForCounter(bytes, counter);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(text))) {
      return { ok: true, counter };
    }
  }
  return { ok: false, counter: null };
}

function otpauthUrl(username, secret, issuer = 'Aurelith XVI: Echoes of the Astral Tide') {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(username || 'player')}`;
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: '30' });
  return `otpauth://totp/${label}?${params.toString()}`;
}

function generateRecoveryCodes(count = 8) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return codes;
}

function hashRecovery(code) {
  const clean = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return crypto.createHash('sha256').update(clean).digest('hex');
}

module.exports = { generateSecret, generateCode, verify, otpauthUrl, generateRecoveryCodes, hashRecovery };
