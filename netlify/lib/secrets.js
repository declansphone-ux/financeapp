// Encrypted storage for the Claude credential.
//
// The credential is encrypted with AES-256-GCM before it is written to the
// app_secrets table. The encryption key comes from DATA_ENCRYPTION_KEY, a
// Netlify environment variable, so a copy of the database alone can't be
// used to recover it. The value is only ever decrypted inside a function
// and is never sent back to the browser.

const crypto = require('crypto');

const SECRET_NAME = 'claude_credential';
const AAD = Buffer.from('financeapp:claude_credential:v1');

function getKey() {
  const raw = process.env.DATA_ENCRYPTION_KEY;
  if (!raw || raw.length < 32) {
    throw new Error('DATA_ENCRYPTION_KEY is not set (needs 32+ characters)');
  }
  return crypto.createHash('sha256').update(raw).digest(); // 32 bytes
}

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  cipher.setAAD(AAD);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
}

function decrypt(stored) {
  const [v, iv, tag, ct] = String(stored).split(':');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('Unrecognised stored credential');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), Buffer.from(iv, 'base64'));
  decipher.setAAD(AAD);
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
}

async function saveCredential(client, value) {
  await client.query(
    `INSERT INTO app_secrets (name, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (name) DO UPDATE SET value = $2, updated_at = now()`,
    [SECRET_NAME, encrypt(value)]
  );
}

// Returns the decrypted credential, or null when none is saved.
async function loadCredential(client) {
  const { rows } = await client.query('SELECT value FROM app_secrets WHERE name = $1', [SECRET_NAME]);
  if (!rows.length) return null;
  return decrypt(rows[0].value);
}

async function credentialStatus(client) {
  const { rows } = await client.query('SELECT updated_at FROM app_secrets WHERE name = $1', [SECRET_NAME]);
  return rows.length ? { connected: true, updatedAt: rows[0].updated_at } : { connected: false };
}

async function deleteCredential(client) {
  await client.query('DELETE FROM app_secrets WHERE name = $1', [SECRET_NAME]);
}

module.exports = { saveCredential, loadCredential, credentialStatus, deleteCredential, getKey };
