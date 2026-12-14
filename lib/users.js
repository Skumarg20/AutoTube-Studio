// Team sign-in (owner, 2026-12-13): every person signs in with their email and their own password, and has a role.
//   admin  - everything: settings, keys, connections, channels, rules, team, deleting
//   editor - makes videos: ideas and the script agent, scripts, plans, cast, videos (approve / reject / remake), library uploads
//   viewer - looks only (no change at all)
// Stored in config/users.json (scrypt hashes only, never the password). The PC that runs the studio is always admin
// (lib/ops.js isLocal). The old single dashboard password (tools/set-password.js) still works while no user exists.
// First admin: node tools/users.js add <email> admin   (the rest from the dashboard: Settings > Team)
import fs from 'fs'; import path from 'path'; import crypto from 'crypto';
import { ROOT } from './store.js';

const FILE = path.join(ROOT, 'config', 'users.json');
export const ROLES = { admin: 'Admin: everything', editor: 'Editor: makes and approves videos', viewer: 'Viewer: can only look' };
let _d = null, _m = 0;
const mtime = () => { try { return fs.statSync(FILE).mtimeMs; } catch { return 0; } };
// read again when the file changed on disk (tools/users.js while the studio runs)
function data() {
  if (!_d || mtime() !== _m) { try { _d = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { _d = {}; } _m = mtime(); }
  _d.users ||= []; _d.secret ||= crypto.randomBytes(32).toString('hex');
  return _d;
}
function write() { const d = data(), t = FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(d, null, 1)); fs.renameSync(t, FILE); _d = d; _m = mtime(); }
export const list = () => data().users;
export const any = () => list().some(u => !u.disabled);
const norm = e => String(e || '').trim().toLowerCase();
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
export const byEmail = e => list().find(u => u.email === norm(e));
export const byId = id => list().find(u => u.id === id);
export const pub = u => u && { id: u.id, email: u.email, name: u.name || '', role: u.role, disabled: !!u.disabled, createdAt: u.createdAt, lastLogin: u.lastLogin || null };
const admins = () => list().filter(u => u.role === 'admin' && !u.disabled);

function checkPwRule(pw) { if (typeof pw !== 'string' || pw.length < 10 || pw.length > 200) throw new Error('the password needs 10 to 200 characters'); }
function hashPw(u, pw) { u.salt = crypto.randomBytes(16).toString('hex'); u.hash = crypto.scryptSync(pw, u.salt, 64).toString('hex'); u.ver = (u.ver || 0) + 1; }

export function add({ email, name = '', role = 'editor', password }) {
  const e = norm(email); if (!EMAIL.test(e)) throw new Error('that is not an email address');
  if (!ROLES[role]) throw new Error('role must be admin, editor or viewer');
  if (byEmail(e)) throw new Error('this email already has an account');
  checkPwRule(password);
  const u = { id: crypto.randomBytes(6).toString('hex'), email: e, name: String(name).trim().slice(0, 60), role, createdAt: Date.now() };
  hashPw(u, password); list().push(u); write(); return pub(u);
}
export function update(id, { role, name, disabled, password } = {}) {
  const u = byId(id); if (!u) throw new Error('no such user');
  const wasAdmin = u.role === 'admin' && !u.disabled;
  if (role !== undefined) { if (!ROLES[role]) throw new Error('role must be admin, editor or viewer'); if (role !== u.role) { u.role = role; u.ver = (u.ver || 0) + 1; } }
  if (name !== undefined) u.name = String(name).trim().slice(0, 60);
  if (disabled !== undefined && !!disabled !== !!u.disabled) { u.disabled = !!disabled; u.ver = (u.ver || 0) + 1; }
  if (password !== undefined) { checkPwRule(password); hashPw(u, password); }
  if (wasAdmin && !admins().length) { _d = null; _m = 0; throw new Error('keep at least one admin who can sign in'); }   // _d = null: drop the change, read the file again
  write(); return pub(u);
}
export function remove(id) {
  const u = byId(id); if (!u) throw new Error('no such user');
  if (u.role === 'admin' && !u.disabled && admins().length === 1) throw new Error('keep at least one admin who can sign in');
  data().users = list().filter(x => x !== u); write();
}
// async scrypt (thread pool): password guesses don't block the server. Same work for unknown emails (no timing hint).
const DUMMY = { salt: '00'.repeat(16), hash: '00'.repeat(64) };
export async function check(email, pw) {
  const u = byEmail(email), r = u && !u.disabled ? u : DUMMY;
  if (typeof pw !== 'string' || !pw || pw.length > 1024) return null;
  const h = await new Promise((ok, no) => crypto.scrypt(pw, r.salt, 64, (e, k) => e ? no(e) : ok(k))), want = Buffer.from(r.hash, 'hex');
  if (r === DUMMY || h.length !== want.length || !crypto.timingSafeEqual(h, want)) return null;
  u.lastLogin = Date.now(); write(); return u;
}
// session cookie value: <id>.<expires>.<version>.<mac>; a new password, role or "disabled" changes the version = signed out
const mac = v => crypto.createHmac('sha256', data().secret).update(v).digest('hex');
export function token(u, days) { const v = `${u.id}.${Date.now() + days * 864e5}.${u.ver || 0}`; return `${v}.${mac(v)}`; }
export function fromToken(t) {
  const p = String(t || '').split('.'); if (p.length !== 4) return null;
  const [id, exp, ver, m] = p, want = mac(`${id}.${exp}.${ver}`);
  if (m.length !== want.length || !crypto.timingSafeEqual(Buffer.from(m), Buffer.from(want)) || +exp < Date.now()) return null;
  const u = byId(id); return u && !u.disabled && String(u.ver || 0) === ver ? u : null;
}

// ---------- what each role may do ----------
// viewer: reading only. editor: these POSTs. admin: everything. (GET pages and files are open to every signed-in role,
// except starting an account connection.)
const EDITOR = [
  /^\/api\/ideas(\/(approve|reject|retry|import))?$/, /^\/api\/script-agent\/run$/, /^\/api\/jobs$/, /^\/api\/topics\/suggest$/,
  /^\/api\/jobs\/[^/]+\/(approve-script|approve-video|reject|revise|script|script-approve|script-rewrite|script-save|back-to-script|cast-change|cast-ok|cast-photo|cast-use|style|thumbnail|regenerate|rerender|remake|resume|hold|edit|as-normal|check|sample|retry-upload|media|voice)$/,
  /^\/api\/characters(\/update)?$/, /^\/api\/library\/(upload|update)$/, /^\/api\/problems\/clear$/, /^\/api\/me\/password$/,
];
export function allowed(role, method, p) {
  if (role === 'admin') return true;
  if (method === 'GET' || method === 'HEAD') return !/^\/connect\//.test(p);
  if (p === '/api/me/password') return role === 'editor' || role === 'viewer';
  return role === 'editor' && EDITOR.some(r => r.test(p));
}

// ---------- forgotten password: a one-time link by email (lib/ops.js /forgot and /reset) ----------
// only a hash of the token is stored; the link works once, for 30 minutes; using it signs the person out everywhere
const RESET_MIN = 30;
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
export function startReset(email) {
  const u = byEmail(email); if (!u || u.disabled) return null;
  const token = crypto.randomBytes(32).toString('base64url');
  u.reset = { h: sha(token), exp: Date.now() + RESET_MIN * 60e3 }; write();
  return { user: u, token, minutes: RESET_MIN };
}
const byReset = token => { if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null; const h = sha(token); return list().find(u => u.reset && u.reset.h === h && u.reset.exp > Date.now() && !u.disabled) || null; };
export const resetValid = token => !!byReset(token);
export function finishReset(token, password) {
  const u = byReset(token); if (!u) throw new Error('This link has expired or was already used. Ask for a new one.');
  checkPwRule(password); hashPw(u, password); delete u.reset; write(); return pub(u);
}
