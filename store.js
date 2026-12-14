// Persistence: Postgres when DATABASE_URL is set, otherwise a JSON file on disk.
// The whole app state is one small document (a few dozen people), saved after every change.
'use strict';
const fs = require('fs');
const path = require('path');

function fileStore() {
  const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
  const file = path.join(dir, 'state.json');
  return {
    kind: 'file (' + file + ')',
    async load() {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    async save(state) {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, file);
    }
  };
}

function pgStore() {
  const { Pool } = require('pg');
  const ssl = process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false };
  const db = new Pool({ connectionString: process.env.DATABASE_URL, ssl, max: 3 });
  let ready = null;
  const init = () => (ready ||= db.query('CREATE TABLE IF NOT EXISTS secret_santa_state (id INT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())'));
  return {
    kind: 'postgres',
    async load() {
      await init();
      const r = await db.query('SELECT data FROM secret_santa_state WHERE id = 1');
      return r.rows[0] ? r.rows[0].data : null;
    },
    async save(state) {
      await init();
      await db.query(
        'INSERT INTO secret_santa_state (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
        [JSON.stringify(state)]
      );
    }
  };
}

module.exports = process.env.DATABASE_URL ? pgStore() : fileStore();
