// netlify/functions/login.js
//
// POST { pin } -> { token } when the PIN matches APP_PIN (a Netlify
// environment variable). After MAX_ATTEMPTS wrong PINs in a row, all login
// attempts are refused for LOCK_MINUTES, which makes guessing the PIN
// impractical. The counter lives in the auth_state table (created on demand).

const crypto = require('crypto');
const { Client } = require('pg');
const { issueToken, safeEqual, json } = require('../lib/auth');

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

function digest(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  const expected = process.env.APP_PIN;
  if (!expected || !process.env.SESSION_SECRET) {
    console.error('Login: APP_PIN or SESSION_SECRET is not set');
    return json(500, { error: 'Server login is not configured.' });
  }

  let pin;
  try {
    pin = JSON.parse(event.body || '{}').pin;
  } catch (e) {
    return json(400, { error: 'Bad request.' });
  }
  if (typeof pin !== 'string' || !/^\d{1,12}$/.test(pin)) {
    return json(400, { error: 'Bad request.' });
  }

  const client = new Client({
    connectionString: process.env.NETLIFY_DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });

  try {
    await client.connect();
    await client.query(`CREATE TABLE IF NOT EXISTS auth_state (
      id INT PRIMARY KEY,
      failed_attempts INT NOT NULL DEFAULT 0,
      locked_until TIMESTAMPTZ
    )`);
    await client.query('INSERT INTO auth_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING');

    await client.query('BEGIN');
    // Row lock so simultaneous guesses can't slip past the attempt counter
    const { rows } = await client.query(
      `SELECT failed_attempts,
              GREATEST(0, CEIL(EXTRACT(EPOCH FROM (locked_until - now()))))::int AS lock_secs
         FROM auth_state WHERE id = 1 FOR UPDATE`
    );
    const state = rows[0];

    if (state.lock_secs > 0) {
      await client.query('COMMIT');
      const mins = Math.ceil(state.lock_secs / 60);
      return json(429, { error: `Too many attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.` });
    }

    if (safeEqual(digest(pin), digest(expected))) {
      await client.query('UPDATE auth_state SET failed_attempts = 0, locked_until = NULL WHERE id = 1');
      await client.query('COMMIT');
      return json(200, { token: issueToken() });
    }

    const failed = state.failed_attempts + 1;
    if (failed >= MAX_ATTEMPTS) {
      await client.query(
        `UPDATE auth_state SET failed_attempts = 0, locked_until = now() + ($1 || ' minutes')::interval WHERE id = 1`,
        [String(LOCK_MINUTES)]
      );
      await client.query('COMMIT');
      return json(429, { error: `Too many attempts. Try again in ${LOCK_MINUTES} minutes.` });
    }
    await client.query('UPDATE auth_state SET failed_attempts = $1 WHERE id = 1', [failed]);
    await client.query('COMMIT');
    const left = MAX_ATTEMPTS - failed;
    return json(401, { error: `Incorrect PIN. ${left} attempt${left === 1 ? '' : 's'} left.` });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    console.error('Login error:', error);
    return json(500, { error: 'Login failed. Please try again.' });
  } finally {
    try { await client.end(); } catch (e) {}
  }
};
