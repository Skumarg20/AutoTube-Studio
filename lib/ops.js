// Production helpers: dashboard login for other devices, daily backups, disk clean-up, health check.
import fs from 'fs'; import path from 'path'; import crypto from 'crypto';
import { ROOT, settings, saveSettings, db, saveNow } from './store.js';
import * as US from './users.js';
import * as MAIL from './mail.js';
import * as AN from './appname.js';

// ---------- login (only when a password was set with: node tools/set-password.js) ----------
const COOKIE = 'hs_session', DAYS = 30;
// on when team users exist (lib/users.js: email + password + role) or the old single password is set
export const loginOn = () => US.any() || !!(settings().remote && settings().remote.hash);
const legacyOn = () => !US.any() && !!(settings().remote && settings().remote.hash);
export function setPassword(pw) {
  if (!pw || pw.length < 10) throw new Error('use at least 10 characters');
  const salt = crypto.randomBytes(16).toString('hex'), hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  saveSettings({ remote: { salt, hash, secret: crypto.randomBytes(32).toString('hex') } });   // new secret = everyone is signed out
}
export function clearPassword() { saveSettings({ remote: null }); }
const sign = v => crypto.createHmac('sha256', settings().remote.secret).update(v).digest('hex');
// async scrypt: runs in the libuv thread pool, so password guesses don't block the server
async function checkPw(pw) {
  const r = settings().remote; if (!r || typeof pw !== 'string' || pw.length > 1024) return false;
  const h = await new Promise((ok, no) => crypto.scrypt(pw, r.salt, 64, (e, k) => e ? no(e) : ok(k))), want = Buffer.from(r.hash, 'hex');
  return h.length === want.length && crypto.timingSafeEqual(h, want);
}
function cookies(req) { return Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(a => a[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))])); }
// the signed-in person ({ email, role, ... }) or null
export function signedIn(req) {
  if (!loginOn()) return null;
  const c = cookies(req)[COOKIE]; if (!c) return null;
  if (US.any()) { const u = US.fromToken(c); return u ? { id: u.id, email: u.email, name: u.name || '', role: u.role } : null; }
  const [exp, mac] = c.split('.'); if (!exp || !mac || +exp < Date.now()) return null;   // the old single password: the owner, admin
  const want = sign(exp); return mac.length === want.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want)) ? { email: 'owner', role: 'admin', legacy: true } : null;
}
// a request is "local" only if it comes straight from this machine and not through a proxy
export function isLocal(req) {
  const h = req.headers;   // anything that came through a proxy or the Cloudflare tunnel is NOT local
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !h['x-forwarded-for'] && !h['x-real-ip'] && !h['cf-connecting-ip'] && !h['cf-ray'];
}
const fails = new Map();   // ip -> [times]
const WIN = 15 * 60e3, PER_IP = 5, GLOBAL = 50, GLOBAL_LOCK = 5 * 60e3, MAX_IPS = 5000, MAX_BUSY = 4;
let allFails = [], lockUntil = 0, busy = 0;   // failures from every address (spoofed or many addresses), global lock, checks in progress
// Cloudflare sets cf-connecting-ip itself (a client can't fake it through the tunnel); X-Forwarded-For is never trusted
// behind a reverse proxy on a private (Docker) network, e.g. Caddy: the client is the last X-Forwarded-For entry (Caddy sets it)
const PRIVATE = /^(::ffff:)?(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/;
function ipOf(req) {
  if (req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']).trim();
  const ra = String(req.socket.remoteAddress || ''), xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  return PRIVATE.test(ra) && xff.length ? xff[xff.length - 1] : ra.trim();
}
function pruneFails(now) {
  allFails = allFails.filter(t => now - t < WIN);
  for (const [ip, ts] of fails) { const r = ts.filter(t => now - t < WIN); if (r.length) fails.set(ip, r); else fails.delete(ip); }
  while (fails.size > MAX_IPS) fails.delete(fails.keys().next().value);   // oldest entries first (Map keeps insertion order)
}
// the sign-in, forgot and reset pages: the studio's own name and logo (lib/appname.js), a light card in the brand colours
const SHELL = (body) => { const b = AN.brand();
  return `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Sign in · ${esc(b.name)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;font:15px/1.5 "Segoe UI",system-ui,-apple-system,sans-serif;color:#1d2b2c;
  background:radial-gradient(900px 500px at 0% 0%,rgba(31,111,115,.16),transparent 60%),radial-gradient(800px 480px at 100% 100%,rgba(226,40,52,.12),transparent 60%),#f3f6f6}
.card{width:min(400px,100%);background:#fff;border-radius:18px;padding:36px 32px 28px;box-shadow:0 1px 2px rgba(16,40,42,.06),0 18px 50px rgba(16,40,42,.12);border-top:4px solid #1f6f73}
.brand{display:flex;flex-direction:column;align-items:center;gap:10px;margin-bottom:22px;text-align:center}
.brand img{max-width:220px;max-height:64px;object-fit:contain}
.brand .name{font-size:20px;font-weight:700;letter-spacing:.2px}
.brand .sub{font-size:13px;color:#6b7b7c;margin-top:6px}.brand .name+.sub{margin-top:-6px}
form{display:grid;gap:14px}
label{display:grid;gap:6px;font-size:13px;font-weight:600;color:#3d4d4e}
.pw{position:relative;display:block}
input{width:100%;font:inherit;padding:12px 14px;border-radius:10px;border:1px solid #d5dfdf;background:#fbfdfd;color:#1d2b2c;outline:none;transition:border-color .15s,box-shadow .15s}
input:focus{border-color:#1f6f73;box-shadow:0 0 0 3px rgba(31,111,115,.15);background:#fff}
.pw input{padding-right:46px}input::-ms-reveal,input::-ms-clear{display:none}
.show{position:absolute;right:6px;top:50%;transform:translateY(-50%);display:grid;place-items:center;width:34px;height:34px;border:0;background:none;color:#6b7b7c;cursor:pointer;padding:0;border-radius:8px}.show:hover{color:#1f6f73}
.show:hover{background:#eef5f5}
button.go{margin-top:4px;font-family:inherit;font-size:15px;font-weight:600;padding:12px 14px;border-radius:10px;border:0;background:#1f6f73;color:#fff;cursor:pointer;transition:background .15s,transform .05s}
button.go:hover{background:#185a5d}button.go:active{transform:translateY(1px)}
.msg{margin:0;padding:10px 12px;border-radius:10px;font-size:14px;background:#fdecee;color:#b3202c;border:1px solid #f6c9ce}
.msg.good{background:#eaf6ef;color:#1d7a44;border-color:#c5e6d2}
.link{color:#1f6f73;font-size:14px;text-align:center;text-decoration:none}.link:hover{text-decoration:underline}
.foot{margin-top:22px;text-align:center;font-size:12px;color:#8a9798}
</style>
<main class=card><div class=brand>${b.logo ? `<img src=/brand/logo.png alt="${esc(b.name)}">` : ''}${b.logo ? '' : `<div class=name>${esc(b.name)}</div>`}<div class=sub>Sign in to make and manage your videos</div></div>
${body}
${AN.branded() ? `<div class=foot>Powered by ${esc(AN.DEFAULT_NAME)}</div>` : ''}</main>
<script>document.querySelectorAll('.show').forEach(b=>{const on=b.innerHTML,off="<svg viewBox='0 0 24 24' width='18' height='18' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' aria-hidden='true'><path d='M3 3l18 18'/><path d='M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a10.3 10.3 0 0 0 5.4-1.6'/><path d='M9.9 9.9a3 3 0 0 0 4.2 4.2'/></svg>";b.onclick=()=>{const i=b.previousElementSibling,v=i.type==='password';i.type=v?'text':'password';b.innerHTML=v?off:on;b.title=v?'Hide':'Show';b.setAttribute('aria-label',v?'Hide password':'Show password');i.focus()}})</script></html>`; };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const HEAD = (msg, good) => msg ? `<p class="msg${good ? ' good' : ''}">${msg}</p>` : '';
const PW = (name, ph, extra = '') => `<span class=pw><input type=password name=${name} placeholder="${ph}" ${extra}><button type=button class=show title=Show aria-label="Show password"><svg viewBox='0 0 24 24' width='18' height='18' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' aria-hidden='true'><path d='M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z'/><circle cx='12' cy='12' r='3'/></svg></button></span>`;
const PAGE = (msg, good) => SHELL(`<form method=post action=/login>${HEAD(msg, good)}${US.any() ? '<label>Email<input type=email name=email placeholder="you@company.com" autofocus autocomplete=username required></label>' : ''}<label>Password${PW('password', 'Your password', (US.any() ? '' : 'autofocus ') + 'autocomplete=current-password required')}</label><button class=go>Sign in</button>${US.any() ? '<a class=link href=/forgot>Forgot password?</a>' : ''}</form>`);
// returns true when it answered the request
export async function loginRoute(req, res, p, readBody) {
  if (p === '/logout') { res.writeHead(302, { 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0`, Location: '/login' }); res.end(); return true; }
  if (p === '/forgot' || p === '/reset') return resetRoute(req, res, p, readBody);
  if (p !== '/login') return false;
  if (req.method !== 'POST') { const q = new URL(req.url, 'http://x').searchParams; res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE(q.get('done') ? 'Password changed. Sign in with the new one.' : '', !!q.get('done'))); return true; }
  const ip = ipOf(req), now = Date.now(); pruneFails(now);
  const recent = fails.get(ip) || [], tooMany = m => { res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '300' }); res.end(PAGE(m)); return true; };
  if (now < lockUntil) return tooMany('Too many wrong passwords from many places. Sign-in is paused for a few minutes.');
  if (recent.length >= PER_IP) return tooMany('Too many tries. Wait 15 minutes.');
  if (busy >= MAX_BUSY) return tooMany('Busy. Try again in a moment.');
  busy++; let ok = false, cut = null, user = null;
  // the place is given back in every case: a body that never arrives counts as a wrong password after 15 s
  try {
    const raw = await Promise.race([Promise.resolve().then(readBody), new Promise(r => { cut = setTimeout(() => r(''), 15e3); })]);
    const q = new URLSearchParams(String(raw || '')), pw = q.get('password') || '';
    if (US.any()) { user = pw ? await US.check(q.get('email') || '', pw) : null; ok = !!user; } else ok = pw && legacyOn() ? await checkPw(pw) : false;
  } catch { ok = false; } finally { clearTimeout(cut); busy--; }
  if (!ok) {
    const t = Date.now(); recent.push(t); fails.delete(ip); fails.set(ip, recent); allFails.push(t);
    if (allFails.length > GLOBAL) { lockUntil = t + GLOBAL_LOCK; allFails = []; console.log('login: over ' + GLOBAL + ' wrong passwords in 15 minutes, sign-in paused for 5 minutes'); }
    console.log(`login: wrong ${US.any() ? 'email or password' : 'password'} from ${ip}`); res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE(US.any() ? 'Wrong email or password.' : 'Wrong password.')); return true;
  }
  fails.delete(ip);
  const exp = String(now + DAYS * 864e5), secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
  if (user) console.log(`login: ${user.email} (${user.role}) signed in from ${ip}`);
  res.writeHead(302, { 'Set-Cookie': `${COOKIE}=${user ? US.token(user, DAYS) : `${exp}.${sign(exp)}`}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DAYS * 86400}${secure}`, Location: '/' }); res.end(); return true;
}
// ---------- forgotten password (team accounts): /forgot asks for the email, /reset?t=... sets a new password ----------
// The link goes to the studio's own public address (never the Host header someone sent). The answer to /forgot is the same
// whether or not the email has an account, and limits stop it being used to flood an inbox.
let publicBase = () => '';
export function setPublicBase(fn) { publicBase = fn; }
const asked = new Map();   // ip or email -> [times]
function tooOften(k, max, now) { const r = (asked.get(k) || []).filter(t => now - t < 3600e3); if (r.length >= max) { asked.set(k, r); return true; } r.push(now); asked.set(k, r); if (asked.size > 5000) asked.delete(asked.keys().next().value); return false; }
const html = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }); res.end(SHELL(body)); return true; };
const FORGOT = (msg, good) => `<form method=post action=/forgot>${HEAD(msg, good)}<label>Email<input type=email name=email placeholder="you@company.com" autofocus required autocomplete=username></label><button class=go>Send me a reset link</button><a class=link href=/login>Back to sign in</a></form>`;
const RESET = (t, msg) => `<form method=post action=/reset>${HEAD(msg)}<input type=hidden name=t value="${esc(t)}"><label>New password${PW('password', '10 or more characters', 'autofocus required minlength=10 autocomplete=new-password')}</label><label>Type it again${PW('password2', 'Same password again', 'required autocomplete=new-password')}</label><button class=go>Set new password</button></form>`;
async function resetRoute(req, res, p, readBody) {
  if (!US.any()) { res.writeHead(302, { Location: '/login' }); res.end(); return true; }
  const body = async () => new URLSearchParams(String(await Promise.race([Promise.resolve().then(readBody), new Promise(r => setTimeout(() => r(''), 15e3))]) || ''));
  if (p === '/forgot') {
    if (req.method !== 'POST') return html(res, 200, FORGOT(MAIL.mailReady() ? 'Type the email you sign in with. We send a link to set a new password.' : 'Email is not set up on this studio. Ask an admin to set a new password for you.', false));
    if (!MAIL.mailReady()) return html(res, 200, FORGOT('Email is not set up on this studio. Ask an admin to set a new password for you.'));
    const now = Date.now(), ip = ipOf(req), email = String((await body()).get('email') || '').trim().toLowerCase().slice(0, 254);
    const same = FORGOT('If this email has an account, a link is on its way. It works once, for 30 minutes. Check spam too.', true);
    if (tooOften('ip:' + ip, 5, now)) return html(res, 429, FORGOT('Too many requests. Try again in an hour.'));
    if (!email || tooOften('em:' + email, 3, now)) return html(res, 200, same);
    const r = US.startReset(email), base = String(publicBase() || '').replace(/\/+$/, '');
    if (r && base) {
      const link = `${base}/reset?t=${r.token}`;
      MAIL.send({ to: r.user.email, subject: `${AN.brand().name}: set a new password`,
        text: `Someone (hopefully you) asked to reset the ${AN.brand().name} password for ${r.user.email}.\n\nSet a new password here (the link works once, for ${r.minutes} minutes):\n${link}\n\nIf you did not ask for this, ignore this email; your password stays the same.`,
        html: `<p>Someone (hopefully you) asked to reset the ${esc(AN.brand().name)} password for <b>${esc(r.user.email)}</b>.</p><p><a href="${esc(link)}">Set a new password</a> (works once, for ${r.minutes} minutes).</p><p>If you did not ask for this, ignore this email; your password stays the same.</p>` })
        .then(() => console.log(`password reset: link sent to ${r.user.email}`)).catch(e => console.log('password reset: email failed: ' + e.message));
    } else if (r) console.log('password reset: no public address for the link (start the public link or set HS_PUBLIC_URL)');
    return html(res, 200, same);
  }
  // /reset
  if (req.method !== 'POST') { const t = new URL(req.url, 'http://x').searchParams.get('t') || ''; return US.resetValid(t) ? html(res, 200, RESET(t, 'Choose a new password.')) : html(res, 400, FORGOT('This link has expired or was already used. Ask for a new one.')); }
  const q = await body(), t = q.get('t') || '', pw = q.get('password') || '';
  if (pw !== (q.get('password2') || '')) return html(res, 400, RESET(t, 'The two passwords are different.'));
  try { const u = US.finishReset(t, pw); console.log(`password reset: ${u.email} set a new password`); res.writeHead(302, { Location: '/login?done=1', 'Referrer-Policy': 'no-referrer' }); res.end(); return true; }
  catch (e) { return US.resetValid(t) ? html(res, 400, RESET(t, esc(e.message))) : html(res, 400, FORGOT(esc(e.message))); }
}

// a signed-in browser on another device: block cross-site form posts (CSRF)
export function sameOrigin(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const o = req.headers.origin || req.headers.referer; if (!o) return true;
  try { return new URL(o).host === (req.headers['x-forwarded-host'] || req.headers.host); } catch { return false; }
}

// ---------- backups: data/db.json + config/*.json, once a day, keep 14 ----------
const BK = path.join(ROOT, 'data', 'backups');
export function backup(force = false) {
  try {
    const day = new Date().toISOString().slice(0, 10), dir = path.join(BK, day);
    if (fs.existsSync(dir) && !force) return null;
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    saveNow();   // the copy below reads db.json from disk
    fs.copyFileSync(path.join(ROOT, 'data', 'db.json'), path.join(dir, 'db.json'));
    for (const f of fs.readdirSync(path.join(ROOT, 'config'))) { const s = path.join(ROOT, 'config', f); if (fs.statSync(s).isFile()) fs.copyFileSync(s, path.join(dir, 'config', f)); }
    for (const f of ['youtube_token.json', 'meta_pages.json']) { const s = path.join(ROOT, 'data', f); if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dir, f)); }
    const CH = path.join(ROOT, 'channels');   // per-channel sign-ins (channels/<id>/config|data/*.json)
    if (fs.existsSync(CH)) for (const c of fs.readdirSync(CH)) for (const sub of ['config', 'data']) { const d = path.join(CH, c, sub); if (!fs.existsSync(d)) continue; const to = path.join(dir, 'channels', c, sub); fs.mkdirSync(to, { recursive: true }); for (const f of fs.readdirSync(d)) if (f.endsWith('.json')) fs.copyFileSync(path.join(d, f), path.join(to, f)); }
    const old = fs.readdirSync(BK).filter(d => /^\d{4}-\d\d-\d\d$/.test(d)).sort().slice(0, -14);
    for (const d of old) fs.rmSync(path.join(BK, d), { recursive: true, force: true });
    return dir;
  } catch (e) { console.log('backup failed: ' + e.message); return null; }
}

// ---------- disk clean-up: the out/ folder (raw picture + sound before mixing, ~0.7 GB per long video) ----------
// kept until the video is published (or rejected) and a few days have passed; final.mp4, plan, voices and images are always kept.
export function cleanup({ days = settings().keepWorkDays ?? 3, frameDays = 7, cacheDays = 30, dry = false } = {}) {
  let freed = 0, n = 0, frames = 0, cacheFreed = 0; const cut = Date.now() - days * 864e5;
  for (const j of db().jobs) {
    if (!['published', 'rejected'].includes(j.status) || (j.updatedAt || 0) > cut) continue;
    const out = path.join(ROOT, 'jobs', j.id, 'out'); if (!fs.existsSync(out)) continue;
    freed += dirSize(out); n++; if (!dry) fs.rmSync(out, { recursive: true, force: true });
  }
  // extracted video frames (img/clips/c<k>/f*.jpg, img/char/<line>/f*.jpg): every build deletes and re-cuts them from media/ and
  // char/<line>.cut.mp4 (lib/v2/build.js, lib/character/clips.js), so they are only needed while a render runs
  const fcut = Date.now() - frameDays * 864e5;
  for (const j of db().jobs) {
    if (!['published', 'rejected', 'failed'].includes(j.status) || (j.updatedAt || 0) > fcut) continue;
    const img = path.join(ROOT, 'jobs', j.id, 'img'), dirs = [path.join(img, 'clips')];
    try { for (const e of fs.readdirSync(path.join(img, 'char'), { withFileTypes: true })) if (e.isDirectory()) dirs.push(path.join(img, 'char', e.name)); } catch {}
    let got = 0;
    for (const d of dirs) { if (!fs.existsSync(d)) continue; try { got += dirSize(d); if (!dry) fs.rmSync(d, { recursive: true, force: true }); } catch {} }
    if (got) { freed += got; frames++; }
  }
  // caches that are made again when needed: Gemini pictures, narrator lines, painted backgrounds
  for (const c of ['gemini-cache', 'voicecache', 'bgcache']) cacheFreed += pruneOld(path.join(ROOT, 'data', c), Date.now() - cacheDays * 864e5, dry);
  freed += cacheFreed;
  return { jobs: n, frameJobs: frames, cacheGB: +(cacheFreed / 1e9).toFixed(2), freedGB: +(freed / 1e9).toFixed(2) };
}
// delete files not used (written or read) since `cut`; returns bytes freed
function pruneOld(d, cut, dry) {
  let s = 0, list; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return 0; }
  for (const e of list) {
    const f = path.join(d, e.name);
    try {
      if (e.isDirectory()) { s += pruneOld(f, cut, dry); continue; }
      const st = fs.statSync(f); if (Math.max(st.mtimeMs, st.atimeMs) > cut) continue;
      s += st.size; if (!dry) fs.rmSync(f, { force: true });
    } catch {}
  }
  return s;
}
function dirSize(d) { let s = 0; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); s += e.isDirectory() ? dirSize(f) : fs.statSync(f).size; } return s; }
export function freeGB(p = ROOT) { try { const s = fs.statfsSync(p); return +(s.bavail * s.bsize / 1e9).toFixed(1); } catch { return null; } }
// before starting a render: null = enough space (or unknown), otherwise the reason to refuse
export const MIN_RENDER_GB = 5;
export function diskTooFull(min = MIN_RENDER_GB) { const f = freeGB(); return f !== null && f < min ? `only ${f} GB free on the disk; a render needs at least ${min} GB. Free some space first.` : null; }

// ---------- daily housekeeping ----------
export function startHousekeeping(note) {
  const tick = () => {
    const b = backup(); if (b) note('backup saved: ' + path.relative(ROOT, b));
    const c = cleanup(); if (c.jobs || c.frameJobs || c.cacheGB) note(`clean-up: removed work files of ${c.jobs} and frames of ${c.frameJobs} finished video(s), ${c.cacheGB} GB of old cache, ${c.freedGB} GB freed`);
    const free = freeGB(); if (free !== null && free < 15) note(`WARNING: only ${free} GB free on the disk. Videos need ~1 GB each; free some space.`);
  };
  setTimeout(tick, 60e3); setInterval(tick, 6 * 3600e3);
}
