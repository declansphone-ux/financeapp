// netlify/functions/ai-settings.js
//
// GET    -> { connected, updatedAt }   whether a Claude credential is saved
// POST   { key } -> { connected: true } checks the credential with Claude, then saves it encrypted
// DELETE -> { connected: false }        removes it
//
// The credential itself is never returned.

const { requireAuth, json } = require('../lib/auth');
const { withClient, ensureAiSchema } = require('../lib/db');
const { saveCredential, credentialStatus, deleteCredential, getKey } = require('../lib/secrets');
const { verifyCredential, describeError, Anthropic } = require('../lib/ai');

exports.handler = async (event) => {
  const denied = requireAuth(event);
  if (denied) return denied;

  try {
    getKey(); // fail early with a clear message if the encryption secret is missing
  } catch (e) {
    console.error('ai-settings:', e.message);
    return json(500, { error: 'The server is missing DATA_ENCRYPTION_KEY. Add it in Netlify and redeploy.' });
  }

  try {
    if (event.httpMethod === 'GET') {
      return json(200, await withClient(async (c) => { await ensureAiSchema(c); return credentialStatus(c); }));
    }

    if (event.httpMethod === 'DELETE') {
      await withClient(async (c) => { await ensureAiSchema(c); await deleteCredential(c); });
      return json(200, { connected: false });
    }

    if (event.httpMethod === 'POST') {
      let key;
      try { key = String(JSON.parse(event.body || '{}').key || '').trim(); } catch (e) { key = ''; }
      if (!/^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(key)) {
        return json(400, { error: 'That doesn\'t look like a Claude key. It should start with "sk-ant-".' });
      }
      try {
        await verifyCredential(key);
      } catch (err) {
        console.error('ai-settings verify failed:', err && err.status);
        const rejected = err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError;
        return json(400, { error: rejected ? 'Claude didn\'t accept that key. Check you copied all of it.' : describeError(err) });
      }
      await withClient(async (c) => { await ensureAiSchema(c); await saveCredential(c, key); });
      return json(200, { connected: true });
    }

    return json(405, { error: 'Method Not Allowed' });
  } catch (err) {
    console.error('ai-settings error:', err);
    return json(500, { error: 'Could not update the AI connection. Try again.' });
  }
};
