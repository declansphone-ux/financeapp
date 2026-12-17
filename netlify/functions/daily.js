// netlify/functions/daily.js
//
// The daily to-do log: what was ticked, press-ups and workout sets, by date.
// GET  ?from=YYYY-MM-DD&to=YYYY-MM-DD -> { logs: { 'YYYY-MM-DD': {...} } }
//                                        plus weights: [{ date, weight, fat }]: older weigh-ins (kg)
//                                        from the scales export in netlify/data/weight-history.json
// POST { date, data }                 -> { ok: true }   (replaces that day)

const { requireAuth, json } = require('../lib/auth');
const { withClient, ensureDailySchema } = require('../lib/db');

// [date, kg, body fat %] per day, exported from the INSMART scales
const WEIGHT_HISTORY = require('../data/weight-history.json')
  .map(([date, weight, fat]) => ({ date, weight, fat }));

const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

exports.handler = async (event) => {
  const denied = requireAuth(event);
  if (denied) return denied;

  try {
    if (event.httpMethod === 'GET') {
      const q = event.queryStringParameters || {};
      if (!isDate(q.from) || !isDate(q.to)) return json(400, { error: 'Bad request.' });
      return await withClient(async (c) => {
        await ensureDailySchema(c);
        const { rows } = await c.query('SELECT date, data FROM daily_log WHERE date >= $1 AND date <= $2', [q.from, q.to]);
        const logs = {};
        rows.forEach((r) => { logs[r.date] = typeof r.data === 'string' ? JSON.parse(r.data) : r.data; });
        return json(200, { logs, weights: WEIGHT_HISTORY });
      });
    }

    if (event.httpMethod === 'POST') {
      let body;
      try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad request.' }); }
      const data = body.data;
      if (!isDate(body.date) || !data || typeof data !== 'object' || Array.isArray(data)) return json(400, { error: 'Bad request.' });
      const text = JSON.stringify(data);
      if (text.length > 20000) return json(400, { error: 'Too much data for one day.' });
      await withClient(async (c) => {
        await ensureDailySchema(c);
        await c.query(
          `INSERT INTO daily_log (date, data, updated_at) VALUES ($1, $2, now())
           ON CONFLICT (date) DO UPDATE SET data = $2, updated_at = now()`, [body.date, text]);
      });
      return json(200, { ok: true });
    }

    return json(405, { error: 'Method Not Allowed' });
  } catch (err) {
    console.error('daily error:', err);
    return json(500, { error: 'Could not save your day. Try again.' });
  }
};
