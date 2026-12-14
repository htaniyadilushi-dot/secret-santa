// Persistence. The whole app state is one small document (a few dozen people).
// Every request reads it fresh, and every change runs inside a lock, so the app is safe
// on hosts that run several copies at once (e.g. Vercel) as well as a single server.
//   - Postgres when DATABASE_URL is set (row lock: SELECT ... FOR UPDATE)
//   - otherwise a JSON file on disk (in-process lock), for running locally
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./logic');

// The connection string, under its usual name or a few common alternatives
// (including the misspelling DATABASE_UR, so a typo in the hosting settings still works).
const DB_URL = process.env.DATABASE_URL || process.env.DATABASE_UR || process.env.POSTGRES_URL || process.env.NEON_DATABASE_URL || '';

function pgStore() {
  const { Pool } = require('pg');
  const ssl = process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false };
  const pool = new Pool({ connectionString: DB_URL, ssl, max: 3, idleTimeoutMillis: 10000 });
  let ready = null;
  const init = () => (ready ||= pool.query(
    'CREATE TABLE IF NOT EXISTS secret_santa_state (id INT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())'
  ).then(() => pool.query(
    'INSERT INTO secret_santa_state (id, data) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [JSON.stringify(L.emptyState())]
  )).catch((e) => { ready = null; throw e; }));

  // If the table or row was removed while the app was running, recreate it once and retry.
  const missing = (e) => e && (e.code === '42P01' || e.message === 'no_state_row');
  const retry = async (fn) => {
    try { await init(); return await fn(); }
    catch (e) { if (!missing(e)) throw e; ready = null; await init(); return fn(); }
  };
  const row = (r) => { if (!r.rows[0]) throw new Error('no_state_row'); return r.rows[0].data; };

  return {
    kind: 'postgres',
    read: () => retry(async () => row(await pool.query('SELECT data FROM secret_santa_state WHERE id = 1'))),
    transact: (fn) => retry(() => transactOnce(fn))
  };

  async function transactOnce(fn) {
    const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const r = await c.query('SELECT data FROM secret_santa_state WHERE id = 1 FOR UPDATE');
        const state = row(r);
        const result = fn(state);
        await c.query('UPDATE secret_santa_state SET data = $1, updated_at = now() WHERE id = 1', [JSON.stringify(state)]);
        await c.query('COMMIT');
        return { state, result };
      } catch (e) {
        try { await c.query('ROLLBACK'); } catch {}
        throw e;
      } finally {
        c.release();
      }
  }
}

function fileStore() {
  const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
  const file = path.join(dir, 'state.json');
  let queue = Promise.resolve();
  const load = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; const fresh = L.emptyState(); save(fresh); return fresh; }
  };
  function save(s) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(s));
    fs.renameSync(file + '.tmp', file);
  }
  return {
    kind: 'file (' + file + ')',
    async read() { await queue; return load(); },
    transact(fn) {
      const run = queue.then(() => { const s = load(); const result = fn(s); save(s); return { state: s, result }; });
      queue = run.catch(() => {});
      return run;
    }
  };
}

// Hosts like Vercel can't save files, so without a database say so clearly instead of failing obscurely.
function missingDbStore() {
  const err = () => Promise.reject(new Error('no_database'));
  return { kind: 'none', read: err, transact: err };
}

module.exports = DB_URL ? pgStore() : (process.env.VERCEL ? missingDbStore() : fileStore());
