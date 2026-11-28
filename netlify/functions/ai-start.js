// netlify/functions/ai-start.js
//
// Queues an AI job and returns its id. The browser then calls
// ai-worker-background with the id (that function can run for minutes, but
// only accepts small request bodies, so the input is stored here first) and
// polls ai-job for the result.
//
// POST { kind: 'chat', messages, context? }
// POST { kind: 'summary', periodId, auto? }   auto: skip if a final summary exists
// POST { kind: 'recurring', since? }           since: skip if the saved report is newer
// POST { kind: 'budget', startDate, endDate, salary, notes }
// -> { jobId } or { skipped: true }

const crypto = require('crypto');
const { requireAuth, json } = require('../lib/auth');
const { withClient, ensureAiSchema } = require('../lib/db');
const { credentialStatus } = require('../lib/secrets');
const { validateMessages } = require('../lib/ai');

const MAX_CONTEXT_CHARS = 400000;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });
  const denied = requireAuth(event);
  if (denied) return denied;

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad request.' }); }

  let input, periodId = null;
  if (body.kind === 'chat') {
    const problem = validateMessages(body.messages);
    if (problem) return json(400, { error: problem });
    if (body.context !== undefined && (typeof body.context !== 'string' || body.context.length > MAX_CONTEXT_CHARS)) {
      return json(400, { error: 'Bad request.' });
    }
    input = { messages: body.messages, context: body.context || null };
  } else if (body.kind === 'summary') {
    if (typeof body.periodId !== 'string' || !body.periodId || body.periodId.length > 100) {
      return json(400, { error: 'Bad request.' });
    }
    periodId = body.periodId;
    input = {};
  } else if (body.kind === 'recurring') {
    periodId = '__recurring'; // so a running check isn't started twice
    input = {};
  } else if (body.kind === 'budget') {
    const date = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    if (!date(body.startDate) || (body.endDate && !date(body.endDate))) return json(400, { error: 'Bad request.' });
    input = {
      startDate: body.startDate,
      endDate: body.endDate || '',
      salary: Number(body.salary) > 0 ? Math.round(Number(body.salary) * 100) / 100 : 0,
      notes: String(body.notes || '').slice(0, 1000),
    };
  } else {
    return json(400, { error: 'Bad request.' });
  }

  try {
    return await withClient(async (c) => {
      await ensureAiSchema(c);
      if (!(await credentialStatus(c)).connected) {
        return json(400, { error: 'Connect Claude first.', notConnected: true });
      }
      // Old jobs (and the screenshots stored with them) are removed after a day
      await c.query(`DELETE FROM ai_jobs WHERE created_at < now() - interval '1 day'`);

      if (body.kind === 'recurring' && body.since) {
        const fresh = await c.query(`SELECT 1 FROM ai_reports WHERE kind = 'recurring' AND generated_at >= $1::date`, [String(body.since).slice(0, 10)]);
        if (fresh.rows.length) return json(200, { skipped: true });
      }
      if (body.kind === 'summary' || body.kind === 'recurring') {
        if (body.kind === 'summary' && body.auto) {
          const done = await c.query('SELECT 1 FROM ai_summaries WHERE period_id = $1 AND is_final', [periodId]);
          if (done.rows.length) return json(200, { skipped: true });
        }
        const running = await c.query(
          `SELECT id FROM ai_jobs WHERE kind IN ('summary', 'recurring') AND period_id = $1
             AND status IN ('pending', 'running') AND created_at > now() - interval '10 minutes'
           ORDER BY created_at DESC LIMIT 1`, [periodId]);
        if (running.rows.length) return json(200, { jobId: running.rows[0].id, existing: true });
      }

      const id = crypto.randomUUID();
      await c.query(
        `INSERT INTO ai_jobs (id, kind, status, input, period_id) VALUES ($1, $2, 'pending', $3, $4)`,
        [id, body.kind, JSON.stringify(input), periodId]
      );
      return json(200, { jobId: id });
    });
  } catch (err) {
    console.error('ai-start error:', err);
    return json(500, { error: 'Could not start the AI request. Try again.' });
  }
};
