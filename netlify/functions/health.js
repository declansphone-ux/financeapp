// netlify/functions/health.js
//
// Weigh-ins, food and energy, and runs from the Life Tracker, read through
// the small "Life Tracker feed" Apps Script (google-apps-script/LifeTrackerFeed.gs).
// The answer is cached for 10 minutes so the app stays quick; ?refresh=1
// asks the feed again.
//
// GET -> { configured, fetchedAt, stale?, error?, today, weightUnit, weights, energy, runs }

const { requireAuth, json } = require('../lib/auth');
const { withClient, ensureDailySchema } = require('../lib/db');

const FRESH_MS = 10 * 60 * 1000;

async function fetchFeed() {
  const url = new URL(process.env.LIFE_FEED_URL);
  url.searchParams.set('key', process.env.LIFE_FEED_KEY);
  url.searchParams.set('days', '120');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('The feed did not answer with data. Check the deployment is set to "Anyone".'); }
    if (!data.ok) throw new Error(data.error || 'The feed refused the request. Check LIFE_FEED_KEY.');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method Not Allowed' });
  const denied = requireAuth(event);
  if (denied) return denied;
  if (!process.env.LIFE_FEED_URL || !process.env.LIFE_FEED_KEY) return json(200, { configured: false });

  const refresh = (event.queryStringParameters || {}).refresh === '1';
  try {
    return await withClient(async (c) => {
      await ensureDailySchema(c);
      const { rows } = await c.query('SELECT data, fetched_at FROM health_cache WHERE id = 1');
      const cached = rows[0] ? { data: typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data, at: new Date(rows[0].fetched_at) } : null;
      if (cached && !refresh && Date.now() - cached.at.getTime() < FRESH_MS) {
        return json(200, { configured: true, fetchedAt: cached.at, ...cached.data });
      }
      try {
        const data = await fetchFeed();
        const keep = { today: data.today, weightUnit: data.weightUnit, weights: data.weights || [], energy: data.energy || [], runs: data.runs || [] };
        await c.query(
          `INSERT INTO health_cache (id, data, fetched_at) VALUES (1, $1, now())
           ON CONFLICT (id) DO UPDATE SET data = $1, fetched_at = now()`, [JSON.stringify(keep)]);
        return json(200, { configured: true, fetchedAt: new Date(), ...keep });
      } catch (err) {
        console.error('health feed error:', err.message);
        const msg = err.name === 'AbortError' ? 'The Life Tracker feed took too long to answer.' : err.message;
        if (cached) return json(200, { configured: true, fetchedAt: cached.at, stale: true, error: msg, ...cached.data });
        return json(200, { configured: true, error: msg, weights: [], energy: [], runs: [] });
      }
    });
  } catch (err) {
    console.error('health error:', err);
    return json(500, { error: 'Could not load health data.' });
  }
};
