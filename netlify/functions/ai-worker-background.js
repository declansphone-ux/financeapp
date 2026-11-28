// netlify/functions/ai-worker-background.js
//
// A Netlify background function (the "-background" suffix): it replies 202
// at once and keeps running for up to 15 minutes, so slow Claude calls
// (screenshots, summaries) aren't cut off. It runs one queued job from
// ai_jobs and stores the result for ai-job to return.
//
// POST { jobId }

const { requireAuth } = require('../lib/auth');
const { withClient, ensureAiSchema, loadFinanceData } = require('../lib/db');
const { loadCredential } = require('../lib/secrets');
const { buildContext, runChat, runSummary, runRecurring, runBudget, describeError, UserFacingError } = require('../lib/ai');

async function finish(jobId, fields) {
  await withClient((c) => c.query(
    `UPDATE ai_jobs SET status = $2, result = $3, error = $4, input = NULL, updated_at = now() WHERE id = $1`,
    [jobId, fields.status, fields.result ? JSON.stringify(fields.result) : null, fields.error || null]
  ));
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405 };
  if (requireAuth(event)) return { statusCode: 401 };

  let jobId;
  try { jobId = String(JSON.parse(event.body || '{}').jobId || ''); } catch (e) { return { statusCode: 400 }; }
  if (!jobId) return { statusCode: 400 };

  // Claim the job (only once), and load what it needs, then close the connection
  // while Claude works.
  let job, credential, data;
  try {
    const loaded = await withClient(async (c) => {
      await ensureAiSchema(c);
      const { rows } = await c.query(
        `UPDATE ai_jobs SET status = 'running', updated_at = now()
          WHERE id = $1 AND status = 'pending' RETURNING kind, input, period_id`, [jobId]);
      if (!rows.length) return null;
      return { job: rows[0], credential: await loadCredential(c), data: await loadFinanceData(c) };
    });
    if (!loaded) return { statusCode: 200 }; // already taken or unknown
    ({ job, credential, data } = loaded);
  } catch (err) {
    console.error('ai-worker load error:', err);
    try { await finish(jobId, { status: 'failed', error: 'Could not load your data. Try again.' }); } catch (e) {}
    return { statusCode: 500 };
  }

  try {
    if (!credential) throw new UserFacingError('Connect Claude first.');
    const input = typeof job.input === 'string' ? JSON.parse(job.input) : job.input;

    if (job.kind === 'chat') {
      // The first turn takes a snapshot of the data; later turns reuse it unchanged
      const isNew = !input.context;
      const context = input.context || buildContext(data, { fullDetailPeriods: 6 });
      const reply = await runChat(credential, { context, messages: input.messages });
      await finish(jobId, { status: 'done', result: { ...reply, context: isNew ? context : undefined } });
    } else if (job.kind === 'summary') {
      const { content, isFinal } = await runSummary(credential, { data, periodId: job.period_id });
      await withClient((c) => c.query(
        `INSERT INTO ai_summaries (period_id, content, is_final, generated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (period_id) DO UPDATE SET content = $2, is_final = $3, generated_at = now()`,
        [job.period_id, JSON.stringify(content), isFinal]
      ));
      await finish(jobId, { status: 'done', result: { periodId: job.period_id } });
    } else if (job.kind === 'recurring') {
      const content = await runRecurring(credential, { data });
      await withClient((c) => c.query(
        `INSERT INTO ai_reports (kind, content, generated_at) VALUES ('recurring', $1, now())
         ON CONFLICT (kind) DO UPDATE SET content = $1, generated_at = now()`,
        [JSON.stringify(content)]
      ));
      await finish(jobId, { status: 'done', result: { kind: 'recurring' } });
    } else if (job.kind === 'budget') {
      const content = await runBudget(credential, { data, input });
      await finish(jobId, { status: 'done', result: content });
    } else {
      throw new UserFacingError('Unknown request.');
    }
  } catch (err) {
    console.error('ai-worker job failed:', job && job.kind, err && (err.status || err.message));
    try { await finish(jobId, { status: 'failed', error: describeError(err) }); } catch (e) {}
  }
  return { statusCode: 200 };
};
