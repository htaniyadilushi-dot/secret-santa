'use strict';
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const L = require('./logic');
const store = require('./store');

const SESSION_MS = 45 * 24 * 3600e3;
const ADMIN_SESSION_MS = 12 * 3600e3;
const LOCK_MS = 10 * 60e3;
const adminPassword = () => process.env.ADMIN_PASSWORD || '';

const token = () => crypto.randomBytes(24).toString('hex');
const safeEq = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
const bearer = (req) => (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
const prune = (s) => {
  const now = Date.now();
  for (const [k, v] of Object.entries(s.sessions || {})) if (v.exp < now) delete s.sessions[k];
  for (const [k, v] of Object.entries(s.adminSessions || {})) if (v < now) delete s.adminSessions[k];
};

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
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
    duplicate_name: [409, 'Someone with that name is already in the exchange.'],
    no_database: [500, 'The app is not connected to its database yet. The organiser needs to add DATABASE_URL in the hosting settings and redeploy.']
  }[e.message];
  if (known) return fail(res, known[0], known[1]);
  console.error(e);
  fail(res, 500, 'Something went wrong. Please try again.');
});

// ---------- Participants ----------

app.get('/api/participants', wrap(async (req, res) => {
  const s = await store.read();
  const list = L.active(s).map((p) => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name));
  res.json({ participants: list });
}));

// ----- Device lock -----
// A giftee is only ever shown to the device (browser session) that made the pick: the
// participant's "owner" session. Choosing someone else's name on another device shows
// "already picked" but never the giftee.
// Picks made before this lock existed get their owner from the oldest session for that
// name, i.e. the first device that opened it. The organiser can hand ownership to a new
// device with "Allow new device" (the next device to open that name becomes the owner).
function oldestSession(s, pid) {
  let best = null, bestExp = Infinity;
  for (const [tok, v] of Object.entries(s.sessions || {})) {
    if (v.pid === pid && v.exp > Date.now() && v.exp < bestExp) { best = tok; bestExp = v.exp; }
  }
  return best;
}
function ownerOf(s, p) {
  if (!p.giftee || p.claimNext) return null;
  if (p.ownerToken && (s.sessions || {})[p.ownerToken]) return p.ownerToken;
  return oldestSession(s, p.id);
}
// Write the derived owners down so they stay fixed from now on.
function fixOwners(s) {
  for (const p of L.active(s)) {
    if (!p.giftee) { delete p.ownerToken; continue; }
    const o = ownerOf(s, p);
    if (o) p.ownerToken = o;
  }
}

app.post('/api/login', wrap(async (req, res) => {
  const { id } = req.body || {};
  const { result } = await store.transact((s) => {
    const p = s.participants[String(id)];
    if (!p || !p.active) return null;
    prune(s);
    fixOwners(s); // before adding the new session, so it can't become an owner by accident
    s.sessions ||= {};
    const tok = token();
    s.sessions[tok] = { pid: p.id, exp: Date.now() + SESSION_MS };
    if (p.claimNext) { p.ownerToken = tok; p.claimNext = false; }
    return tok;
  });
  if (!result) return fail(res, 404, 'Please choose your name from the list.');
  res.json({ token: result });
}));

function whoIs(s, req) {
  const tok = bearer(req);
  const sess = (s.sessions || {})[tok];
  const p = sess && sess.exp > Date.now() && s.participants[sess.pid];
  return p && p.active ? { p, tok } : null;
}

function view(s, p, tok) {
  const mine = !!p.giftee && ownerOf(s, p) === tok;
  return {
    id: p.id,
    name: p.name,
    status: p.giftee && !mine ? 'picked_elsewhere' : L.status(p),
    giftee: mine ? s.participants[p.giftee].name : null,
    notice: p.giftee ? null : p.notice,
    cardsLeft: L.pool(s).filter((id) => id !== p.id).length
  };
}

app.get('/api/me', wrap(async (req, res) => {
  const s = await store.read();
  const w = whoIs(s, req);
  if (!w) return fail(res, 401, 'Please choose your name again.');
  res.json(view(s, w.p, w.tok));
}));

app.post('/api/draw', wrap(async (req, res) => {
  const { state, result } = await store.transact((s) => {
    const w = whoIs(s, req);
    if (!w) return null;
    L.draw(s, w.p.id);
    w.p.ownerToken = w.tok; // this device made the pick, so only it can see the result
    w.p.claimNext = false;
    return w;
  });
  if (!result) return fail(res, 401, 'Please choose your name again.');
  res.json(view(state, state.participants[result.p.id], result.tok));
}));

// "Switch name" only forgets the name on this screen; the device keeps its session so the
// person can come back to their own giftee.
app.post('/api/logout', (req, res) => res.json({ ok: true }));

// ---------- Admin (never sees pairings) ----------

const adminTries = new Map();
app.post('/api/admin/login', wrap(async (req, res) => {
  if (adminPassword().length < 6) return fail(res, 500, 'The ADMIN_PASSWORD setting is missing or shorter than 6 characters. Add it in your hosting settings and redeploy.');
  const ip = req.ip;
  const a = adminTries.get(ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) return fail(res, 429, 'Too many attempts. Please wait a few minutes.');
  if (!safeEq((req.body || {}).password || '', adminPassword())) {
    a.n += 1;
    if (a.n >= 8) { a.until = Date.now() + LOCK_MS; a.n = 0; }
    adminTries.set(ip, a);
    return fail(res, 401, 'Incorrect admin password.');
  }
  adminTries.delete(ip);
  const { result } = await store.transact((s) => {
    prune(s);
    s.adminSessions ||= {};
    const tok = token();
    s.adminSessions[tok] = Date.now() + ADMIN_SESSION_MS;
    return tok;
  });
  res.json({ token: result });
}));

const isAdminIn = (s, req) => { const exp = (s.adminSessions || {})[bearer(req)]; return !!exp && exp > Date.now(); };

function overview(s) {
  const people = L.active(s).sort((a, b) => a.name.localeCompare(b.name));
  const rows = people.map((p) => ({ id: p.id, name: p.name, status: L.status(p), waitingDevice: !!p.claimNext }));
  const count = (st) => rows.filter((r) => r.status === st).length;
  return {
    summary: { total: rows.length, picked: count('picked'), notPicked: count('not_picked'), needsRepick: count('needs_repick') },
    participants: rows,
    alerts: people.filter((p) => p.alert && !p.giftee).map((p) => ({ id: p.id, name: p.name, reason: p.notice }))
  };
}

// Runs an admin change inside the lock, then answers with the fresh overview.
const adminChange = (fn) => wrap(async (req, res) => {
  const { state, result } = await store.transact((s) => {
    if (!isAdminIn(s, req)) return 'unauthorised';
    fn(s, req);
    return 'ok';
  });
  if (result === 'unauthorised') return fail(res, 401, 'Please sign in as admin.');
  res.json(overview(state));
});

// Who is buying for whom. Only fetched when the organiser clicks "Show", never stored in the browser.
app.get('/api/admin/pairings', wrap(async (req, res) => {
  const s = await store.read();
  if (!isAdminIn(s, req)) return fail(res, 401, 'Please sign in as admin.');
  const pairs = L.active(s).filter((p) => p.giftee)
    .map((p) => ({ id: p.id, giftee: s.participants[p.giftee].name }));
  res.json({ pairs });
}));

app.get('/api/admin/overview', wrap(async (req, res) => {
  const s = await store.read();
  if (!isAdminIn(s, req)) return fail(res, 401, 'Please sign in as admin.');
  res.json(overview(s));
}));

app.post('/api/admin/participants', adminChange((s, req) => L.add(s, (req.body || {}).name)));
app.delete('/api/admin/participants/:id', adminChange((s, req) => L.remove(s, req.params.id)));
app.post('/api/admin/participants/:id/new-device', adminChange((s, req) => {
  const p = s.participants[req.params.id];
  if (!p || !p.active) throw new Error('not_active');
  delete p.ownerToken;
  p.claimNext = true;
}));
app.post('/api/admin/alerts/:id/dismiss', adminChange((s, req) => { const p = s.participants[req.params.id]; if (p) p.alert = false; }));

// Testing helpers: wipe draws, or go back to the original name list.
app.post('/api/admin/reset', adminChange((s, req) => {
  const mode = (req.body || {}).mode;
  if (mode === 'all') s.participants = L.emptyState().participants;
  else if (mode === 'draws') for (const p of Object.values(s.participants)) Object.assign(p, { giftee: null, repick: false, notice: null, alert: false, ownerToken: undefined, claimNext: false });
  else return;
  s.sessions = {}; // everyone goes back to the "choose your name" screen
}));

app.post('/api/admin/logout', wrap(async (req, res) => {
  const t = bearer(req);
  if (t) await store.transact((s) => { if (s.adminSessions) delete s.adminSessions[t]; });
  res.json({ ok: true });
}));

// ---------- Pages ----------
// The page files are bundled into pages.js so they work on every host, Vercel included.
const pages = require('./pages');
const sendPage = (name) => (req, res) => {
  const f = pages[name];
  res.set('Content-Type', f.type);
  res.set('Cache-Control', name.endsWith('.html') || !req.query.v ? 'no-cache' : 'public, max-age=31536000, immutable');
  res.send(f.body);
};
app.get(['/', '/index.html'], sendPage('/index.html'));
app.get(['/admin', '/admin.html'], sendPage('/admin.html'));
for (const name of Object.keys(pages)) if (!name.endsWith('.html')) app.get(name, sendPage(name));
app.get('/healthz', (req, res) => res.send('ok'));

module.exports = app;

if (require.main === module) {
  if (adminPassword().length < 6) console.warn('Warning: set ADMIN_PASSWORD (6+ characters) to use the admin dashboard.');
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`Secret Santa running on port ${port} using ${store.kind}`));
}
