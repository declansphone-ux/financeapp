// netlify/functions/ai-job.js
//
// GET ?id=<jobId> -> { status: 'pending'|'running'|'done'|'failed', result?, error? }

const { requireAuth, json } = require('../lib/auth');
const { withClient, ensureAiSchema } = require('../lib/db');

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method Not Allowed' });
  const denied = requireAuth(event);
  if (denied) return denied;

  const id = String((event.queryStringParameters || {}).id || '');
  if (!/^[0-9a-f-]{36}$/.test(id)) return json(400, { error: 'Bad request.' });

  try {
    return await withClient(async (c) => {
      await ensureAiSchema(c);
      const { rows } = await c.query(
        `SELECT status, result, error,
                EXTRACT(EPOCH FROM (now() - created_at))::int AS age,
                EXTRACT(EPOCH FROM (now() - updated_at))::int AS idle
           FROM ai_jobs WHERE id = $1`, [id]);
      if (!rows.length) return json(404, { error: 'Request not found.' });
      const job = rows[0];
      // A job that never started, or stopped reporting, has failed
      if (job.status === 'pending' && job.age > 120) {
        return json(200, { status: 'failed', error: 'The AI request didn\'t start. Try again.' });
      }
      if (job.status === 'running' && job.idle > 16 * 60) {
        return json(200, { status: 'failed', error: 'The AI request timed out. Try again.' });
      }
      const result = typeof job.result === 'string' ? JSON.parse(job.result) : job.result;
      return json(200, { status: job.status, result: result || undefined, error: job.error || undefined });
    });
  } catch (err) {
    console.error('ai-job error:', err);
    return json(500, { error: 'Could not check the AI request.' });
  }
};
