'use strict';
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const L = require('./logic');
const store = require('./store');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 6) {
  console.error('Set the ADMIN_PASSWORD environment variable (at least 6 characters) before starting.');
  process.exit(1);
}

const SESSION_MS = 45 * 24 * 3600e3;
const ADMIN_SESSION_MS = 12 * 3600e3;
const LOCK_MS = 10 * 60e3;

let state;
let queue = Promise.resolve();

// Every change runs one at a time on a copy, and only replaces the live state once saved.
function mutate(fn) {
  const run = queue.then(async () => {
    const next = structuredClone(state);
    const result = fn(next);
    await store.save(next);
    state = next;
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

const token = () => crypto.randomBytes(24).toString('hex');
const safeEq = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
const bearer = (req) => (req.get('authorization') || '').replace(/^Bearer\s+/i, '');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});

const fail = (res, code, error) => res.status(code).json({ error });
const wrap = (h) => (req, res) => Promise.resolve(h(req, res)).catch((e) => {
  const known = {
    not_active: [404, 'That person is no longer in the exchange.'],
    already_picked: [409, 'You have already picked a card.'],
    no_valid_giftee: [409, 'No card is available right now. Please try again in a moment.'],
    bad_name: [400, 'Please enter a name (up to 40 characters).'],
    duplicate_name: [409, 'Someone with that name is already in the exchange.']
  }[e.message];
  if (known) return fail(res, known[0], known[1]);
  console.error(e);
  fail(res, 500, 'Something went wrong. Please try again.');
});

// ---------- Participants ----------

app.get('/api/participants', (req, res) => {
  const list = L.active(state).map((p) => ({ id: p.id, name: p.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  res.json({ participants: list });
});

app.post('/api/login', wrap(async (req, res) => {
  const { id } = req.body || {};
  const p = state.participants[id];
  if (!p || !p.active) return fail(res, 404, 'Please choose your name from the list.');
  const t = await mutate((s) => {
    for (const [k, v] of Object.entries(s.sessions)) if (v.exp < Date.now()) delete s.sessions[k];
    const tok = token();
    s.sessions[tok] = { pid: id, exp: Date.now() + SESSION_MS };
    return tok;
  });
  res.json({ token: t });
}));

function me(req, res) {
  const sess = state.sessions[bearer(req)];
  const p = sess && sess.exp > Date.now() && state.participants[sess.pid];
  if (!p || !p.active) { fail(res, 401, 'Please sign in again.'); return null; }
  return p;
}

function view(p) {
  const pool = L.pool(state).filter((id) => id !== p.id);
  return {
    name: p.name,
    status: L.status(p),
    giftee: p.giftee ? state.participants[p.giftee].name : null,
    notice: p.giftee ? null : p.notice,
    cardsLeft: pool.length
  };
}

app.get('/api/me', (req, res) => {
  const p = me(req, res);
  if (p) res.json(view(p));
});

app.post('/api/draw', wrap(async (req, res) => {
  const p = me(req, res);
  if (!p) return;
  await mutate((s) => L.draw(s, p.id));
  res.json(view(state.participants[p.id]));
}));

app.post('/api/logout', wrap(async (req, res) => {
  const t = bearer(req);
  if (state.sessions[t]) await mutate((s) => { delete s.sessions[t]; });
  res.json({ ok: true });
}));

// ---------- Admin (never sees pairings) ----------

const adminTries = new Map();
app.post('/api/admin/login', wrap(async (req, res) => {
  const ip = req.ip;
  const a = adminTries.get(ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) return fail(res, 429, 'Too many attempts. Please wait a few minutes.');
  if (!safeEq((req.body || {}).password || '', ADMIN_PASSWORD)) {
    a.n += 1;
    if (a.n >= 8) { a.until = Date.now() + LOCK_MS; a.n = 0; }
    adminTries.set(ip, a);
    return fail(res, 401, 'Incorrect admin password.');
  }
  adminTries.delete(ip);
  const t = await mutate((s) => {
    for (const [k, v] of Object.entries(s.adminSessions)) if (v < Date.now()) delete s.adminSessions[k];
    const tok = token();
    s.adminSessions[tok] = Date.now() + ADMIN_SESSION_MS;
    return tok;
  });
  res.json({ token: t });
}));

const isAdmin = (req, res, next) => {
  const exp = state.adminSessions[bearer(req)];
  if (!exp || exp < Date.now()) return fail(res, 401, 'Please sign in as admin.');
  next();
};

function overview() {
  const people = L.active(state).sort((a, b) => a.name.localeCompare(b.name));
  const rows = people.map((p) => ({ id: p.id, name: p.name, status: L.status(p) }));
  const count = (st) => rows.filter((r) => r.status === st).length;
  return {
    summary: { total: rows.length, picked: count('picked'), notPicked: count('not_picked'), needsRepick: count('needs_repick') },
    participants: rows,
    alerts: people.filter((p) => p.alert && !p.giftee).map((p) => ({ id: p.id, name: p.name, reason: p.notice }))
  };
}

app.get('/api/admin/overview', isAdmin, (req, res) => res.json(overview()));

app.post('/api/admin/participants', isAdmin, wrap(async (req, res) => {
  await mutate((s) => L.add(s, (req.body || {}).name));
  res.json(overview());
}));

app.delete('/api/admin/participants/:id', isAdmin, wrap(async (req, res) => {
  await mutate((s) => L.remove(s, req.params.id));
  res.json(overview());
}));

app.post('/api/admin/alerts/:id/dismiss', isAdmin, wrap(async (req, res) => {
  await mutate((s) => { const p = s.participants[req.params.id]; if (p) p.alert = false; });
  res.json(overview());
}));

// Testing helpers: wipe draws, or go back to the original name list.
app.post('/api/admin/reset', isAdmin, wrap(async (req, res) => {
  const mode = (req.body || {}).mode;
  if (mode !== 'draws' && mode !== 'all') return fail(res, 400, 'Unknown reset type.');
  await mutate((s) => {
    if (mode === 'all') {
      const fresh = L.emptyState();
      s.participants = fresh.participants;
    } else {
      for (const p of Object.values(s.participants)) Object.assign(p, { giftee: null, repick: false, notice: null, alert: false });
    }
    s.sessions = {}; // everyone goes back to the "choose your name" screen
  });
  res.json(overview());
}));

app.post('/api/admin/logout', isAdmin, wrap(async (req, res) => {
  const t = bearer(req);
  await mutate((s) => { delete s.adminSessions[t]; });
  res.json({ ok: true });
}));

// ---------- Pages ----------
const pub = path.join(__dirname, 'public');
app.get('/admin', (req, res) => res.sendFile(path.join(pub, 'admin.html')));
app.use(express.static(pub, { index: 'index.html', extensions: ['html'] }));
app.get('/healthz', (req, res) => res.send('ok'));

(async () => {
  state = await store.load();
  if (!state) {
    state = L.emptyState();
    await store.save(state);
    console.log(`Seeded ${L.SEED_NAMES.length} participants.`);
  }
  state.sessions ||= {}; state.adminSessions ||= {};
  app.set('trust proxy', 1);
  app.listen(PORT, () => console.log(`Secret Santa running on port ${PORT} using ${store.kind}`));
})().catch((e) => { console.error('Failed to start:', e); process.exit(1); });
