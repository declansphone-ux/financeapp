// Shared login-token helpers for the Netlify functions.
//
// Tokens are "<payload>.<signature>": a base64url JSON payload signed with
// HMAC-SHA256 using SESSION_SECRET (a Netlify environment variable). The
// browser keeps the token in memory only and sends it as
// "Authorization: Bearer <token>".

const crypto = require('crypto');

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function getSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    // Fail closed: never issue or accept tokens with a missing/weak secret
    throw new Error('SESSION_SECRET is not set (needs 32+ characters)');
  }
  return secret;
}

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

function hmac(data) {
  return crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function issueToken() {
  const payload = b64url(JSON.stringify({ exp: Date.now() + TOKEN_TTL_MS }));
  return `${payload}.${hmac(payload)}`;
}

function verifyToken(token) {
  if (typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!safeEqual(sig, hmac(payload))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof exp === 'number' && exp > Date.now();
  } catch (e) {
    return false;
  }
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
}

// Returns null when the request carries a valid token, otherwise the
// response to send back. Usage:
//   const denied = requireAuth(event); if (denied) return denied;
function requireAuth(event) {
  const headers = event.headers || {};
  const header = headers.authorization || headers.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  try {
    if (match && verifyToken(match[1].trim())) return null;
  } catch (e) {
    console.error('Auth configuration error:', e.message);
    return json(500, { error: 'Server login is not configured.' });
  }
  return json(401, { error: 'Not logged in or session expired.' });
}

module.exports = { issueToken, verifyToken, requireAuth, safeEqual, json };
