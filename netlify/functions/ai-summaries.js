// netlify/functions/ai-summaries.js
//
// GET -> { summaries: [{ periodId, content, isFinal, generatedAt }], running: [periodId] }

const { requireAuth, json } = require('../lib/auth');
const { withClient, ensureAiSchema } = require('../lib/db');

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method Not Allowed' });
  const denied = requireAuth(event);
  if (denied) return denied;

  try {
    return await withClient(async (c) => {
      await ensureAiSchema(c);
      const s = await c.query('SELECT period_id, content, is_final, generated_at FROM ai_summaries');
      const r = await c.query(
        `SELECT DISTINCT period_id, id FROM ai_jobs WHERE kind = 'summary'
           AND status IN ('pending', 'running') AND created_at > now() - interval '10 minutes'`);
      return json(200, {
        summaries: s.rows.map((x) => ({
          periodId: x.period_id,
          content: typeof x.content === 'string' ? JSON.parse(x.content) : x.content,
          isFinal: x.is_final,
          generatedAt: x.generated_at,
        })),
        running: r.rows.map((x) => ({ periodId: x.period_id, jobId: x.id })),
      });
    });
  } catch (err) {
    console.error('ai-summaries error:', err);
    return json(500, { error: 'Could not load summaries.' });
  }
};
