// Shared database helpers for the Netlify functions.

const { Client } = require('pg');

function newClient() {
  return new Client({
    connectionString: process.env.NETLIFY_DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
}

// Opens a connection, runs fn(client), and always closes it.
async function withClient(fn) {
  const client = newClient();
  await client.connect();
  try {
    return await fn(client);
  } finally {
    try { await client.end(); } catch (e) {}
  }
}

// Tables used by the AI features. Safe to run on every request.
async function ensureAiSchema(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS app_secrets (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  await client.query(`CREATE TABLE IF NOT EXISTS ai_jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    input JSONB,
    result JSONB,
    error TEXT,
    period_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  await client.query(`CREATE TABLE IF NOT EXISTS ai_reports (
    kind TEXT PRIMARY KEY,
    content JSONB NOT NULL,
    generated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  await client.query(`CREATE TABLE IF NOT EXISTS ai_summaries (
    period_id TEXT PRIMARY KEY,
    content JSONB NOT NULL,
    is_final BOOLEAN NOT NULL DEFAULT false,
    generated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
}

// The same data get-data returns: { periods, subcategories, bankAccounts }
async function loadFinanceData(client) {
  const periodsResult = await client.query('SELECT periods FROM "finance_data"');
  const periods = periodsResult.rows
    .map((row) => row.periods)
    .filter((p) => p !== null)
    .flat();
  const cfg = await client.query('SELECT id, app_config FROM subcategories_data WHERE id IN (1, 2, 3)');
  let subcategories = {};
  let bankAccounts = [];
  let hustles = [];
  cfg.rows.forEach((row) => {
    if (row.id === 1 && row.app_config) subcategories = row.app_config.subcategories || {};
    if (row.id === 2 && row.app_config) bankAccounts = row.app_config.bankAccounts || [];
    if (row.id === 3 && row.app_config) hustles = row.app_config.hustles || [];
  });
  return { periods, subcategories, bankAccounts, hustles };
}

// Tables for the daily to-do list and the cached Life Tracker feed.
async function ensureDailySchema(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS daily_log (
    date TEXT PRIMARY KEY,
    data JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  await client.query(`CREATE TABLE IF NOT EXISTS health_cache (
    id INT PRIMARY KEY,
    data JSONB NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
}

module.exports = { withClient, ensureAiSchema, ensureDailySchema, loadFinanceData };
