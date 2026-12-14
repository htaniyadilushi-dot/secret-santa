// Pure draw logic. Works on a plain state object so it can be tested without a server.
'use strict';
const crypto = require('crypto');

const SEED_NAMES = [
  'Ashika', 'Vindhya', 'Rislan', 'Hashitha', 'Vino', 'Ushani', 'Taniya', 'Suthan',
  'Suhaim', 'Janaka', 'Hirushika', 'Rihan', 'Nethmi', 'Lasantha', 'Nilu', 'Zakir',
  'Shashika', 'Prasanna', 'Subhashini', 'Manoji', 'Bhagya', 'Irshaf', 'Jenny', 'Erushmie',
  'Anjana', 'Indika', 'Lihini', 'Dhanusha', 'Seethapthy', 'Imalka', 'Hashini', 'Savindrie',
  'Ruth', 'Jinthuja', 'Prabani', 'Thiru', 'Indrajith', 'Yenuka'
];

function newParticipant(name) {
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    active: true,
    giftee: null,        // id of the person they drew
    repick: false,       // true when their draw was cleared by the system
    notice: null,        // 'giftee_left' | 'reshuffle' – shown to the participant
    alert: false,        // shown to the admin as "needs re-pick" until dismissed or re-picked
    createdAt: Date.now()
  };
}

function emptyState() {
  const state = { version: 1, participants: {}, sessions: {}, adminSessions: {} };
  for (const n of SEED_NAMES) {
    const p = newParticipant(n);
    state.participants[p.id] = p;
  }
  return state;
}

const active = (s) => Object.values(s.participants).filter((p) => p.active);

// People who still need to draw.
const drawers = (s) => active(s).filter((p) => !p.giftee).map((p) => p.id);

// Active people nobody has drawn yet.
function pool(s) {
  const taken = new Set(active(s).map((p) => p.giftee).filter(Boolean));
  return active(s).filter((p) => !taken.has(p.id)).map((p) => p.id);
}

function status(p) {
  if (p.giftee) return 'picked';
  if (p.repick) return 'needs_repick';
  return 'not_picked';
}

// The only impossible end state: one person left to draw and the only name left is their own.
function isStuck(D, G) {
  return D.length === 1 && G.length === 1 && D[0] === G[0];
}

const randomItem = (arr) => arr[crypto.randomInt(arr.length)];

// Called after any change to the group. If the last remaining drawer would only have
// their own name, quietly clear one other person's draw so both can re-pick validly.
// Returns the id of the person whose draw was reset, or null.
function fixDeadlock(s) {
  const D = drawers(s);
  const G = pool(s);
  if (!isStuck(D, G)) return null;
  const stuck = D[0];
  const candidates = active(s).filter((p) => p.giftee && p.giftee !== stuck);
  if (!candidates.length) return null;
  const a = randomItem(candidates);
  a.giftee = null;
  delete a.ownerToken;
  a.repick = true;
  a.notice = 'reshuffle';
  a.alert = true;
  return a.id;
}

// Draw a giftee for `pid`. The card picked is only the visual: the server chooses a giftee
// at random from the choices that keep the rest of the draw completable.
function draw(s, pid) {
  const p = s.participants[pid];
  if (!p || !p.active) throw new Error('not_active');
  if (p.giftee) throw new Error('already_picked');

  for (let attempt = 0; attempt < 2; attempt++) {
    const D = drawers(s).filter((id) => id !== pid);
    const G = pool(s);
    const valid = G.filter((g) => g !== pid && !isStuck(D, G.filter((x) => x !== g)));
    if (valid.length) {
      p.giftee = randomItem(valid);
      delete p.ownerToken;
      p.repick = false;
      p.notice = null;
      p.alert = false;
      return p.giftee;
    }
    fixDeadlock(s); // only reachable if the pool was already broken; repair and retry once
  }
  throw new Error('no_valid_giftee');
}

// Person X steps out.
function remove(s, xid) {
  const x = s.participants[xid];
  if (!x || !x.active) throw new Error('not_active');
  x.active = false;
  x.giftee = null; // X's giftee (if any) is back in the pool
  x.repick = false;
  x.notice = null;
  x.alert = false;
  const affected = [];
  for (const z of active(s)) {
    if (z.giftee === xid) {
      z.giftee = null;
      delete z.ownerToken;
      z.repick = true;
      z.notice = 'giftee_left';
      z.alert = true;
      affected.push(z.id);
    }
  }
  for (const [t, sess] of Object.entries(s.sessions)) if (sess.pid === xid) delete s.sessions[t];
  const reshuffled = fixDeadlock(s);
  if (reshuffled) affected.push(reshuffled);
  return affected;
}

function add(s, name) {
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean || clean.length > 40) throw new Error('bad_name');
  const lower = clean.toLowerCase();
  if (active(s).some((p) => p.name.toLowerCase() === lower)) throw new Error('duplicate_name');
  // Someone who stepped out and comes back gets a fresh start.
  let p = Object.values(s.participants).find((q) => !q.active && q.name.toLowerCase() === lower);
  if (p) {
    Object.assign(p, { active: true, giftee: null, repick: false, notice: null, alert: false, name: clean });
  } else {
    p = newParticipant(clean);
    s.participants[p.id] = p;
  }
  const reshuffled = fixDeadlock(s);
  return { id: p.id, reshuffled };
}

module.exports = { SEED_NAMES, emptyState, active, drawers, pool, status, draw, remove, add, fixDeadlock, isStuck };
