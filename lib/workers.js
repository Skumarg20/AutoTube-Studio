// Render queue + worker pool.
// Videos waiting to be made sit in db.jobs with status "queued_render". Worker processes (worker.js) on this PC
// or on other PCs ask for the next one (Shorts first), report progress, and hand back the finished files.
// A worker that stops answering loses its videos after a short lease; they go back into the queue.
import fs from 'fs'; import path from 'path'; import crypto from 'crypto'; import os from 'os'; import { spawn } from 'child_process';
import { ROOT, db, save, job, settings, saveSettings } from './store.js';
import { issueFor, classify } from './errors.js';
import { diskTooFull } from './ops.js';

// ---------- progress of a video being made (job.progress), for the dashboard's progress card ----------
// stage: from the log lines (works for every pipeline and every worker); items, waits and warnings: from the worker's
// structured progress (lib/jobctx.js progress). lastAt = the last real step forward (not a "still trying" line).
const STAGES = [['voice', /^voice:/], ['pictures', /^(your media:|photos:|cast: \d+ storyboard|cast: saved|backgrounds:)/], ['clips', /^cast: (\d+ character lines|line \d|\d+\/\d+ clips)/],
  ['edit', /^(timing:|timeline:|themes:|faces|video editor|editor:|scenes?:|director)/i], ['final', /^(picture:|audio:|master:|thumbnail|done:|sending the finished)/]];
export const STAGE_ORDER = ['pictures', 'voice', 'clips', 'edit', 'final'];   // the order a build runs them (lib/v2/build.js)
export function startProgress(j) { j.progress = { stage: 'start', startedAt: Date.now(), lastAt: Date.now(), items: {}, waiting: null, warning: null }; }
function progressFromLines(j, lines) {
  const P = j.progress || (startProgress(j), j.progress);
  for (const raw of lines) {
    const l = String(raw);
    const st = STAGES.find(([, re]) => re.test(l));
    if (st && STAGE_ORDER.indexOf(st[0]) >= STAGE_ORDER.indexOf(P.stage)) P.stage = st[0];
    if (!/still trying the rest/.test(l)) { P.lastAt = Date.now(); if (P.waiting && !/^cast: \d+\/\d+ clips/.test(l)) P.waiting = null; }
    const pct = /picture: .*?(\d{1,3})%/.exec(l); if (pct) P.pct = +pct[1];
  }
}
function progressFromWorker(j, p) {
  const P = j.progress || (startProgress(j), j.progress);
  if (p.stage && STAGE_ORDER.indexOf(p.stage) >= STAGE_ORDER.indexOf(P.stage)) P.stage = p.stage;
  for (const [id, it] of Object.entries(p.items || {})) P.items[id] = { ...(P.items[id] || {}), ...it };
  if (p.total != null) P.total = p.total; if (p.done != null) P.done = p.done;
  if (p.waiting) P.waiting = { ...p.waiting, since: (P.waiting && P.waiting.code === p.waiting.code && P.waiting.since) || p.waiting.at };
  if (p.warning) P.warning = p.warning;
  if (p.lastAt) { P.lastAt = p.lastAt; P.waiting = null; }
}

const LEASE_MS = 10 * 60 * 1000;     // a worker must check in at least this often per video (directing a video can keep a PC very busy)
const MAX_TRIES = 3;                 // a video that crashes workers this many times is marked failed
const workers = new Map();           // id -> { id, name, host, slots, jobs: [], lastSeen, shared }
let hooks = null;                    // { setStatus, jlog, onRendered, note }

export function init(h) { hooks = h; setInterval(expireLeases, 15 * 1000); }
export function token() { let t = settings().workerToken; if (!t) { t = crypto.randomBytes(18).toString('base64url'); saveSettings({ workerToken: t }); } return t; }
export const authOk = req => req.headers['x-worker-token'] === token();

// order: Shorts first (they are quick and often waited for), then whatever has waited longest
function nextJob(busy = [], longBusy = false) {   // never hand out a video some worker is still building; at most settings.longsPerPC (2) long videos per PC, so a Short slot stays free
  return db().jobs.filter(j => j.status === 'queued_render' && !busy.includes(j.id) && !(longBusy && j.format === 'long'))
    .sort((a, b) => (a.format === 'short' ? 0 : 1) - (b.format === 'short' ? 0 : 1) || (a.queuedAt || a.updatedAt || 0) - (b.queuedAt || b.updatedAt || 0))[0];
}
export function queued(j) { j.queuedAt = Date.now(); delete j.lease; }
export function stats() {
  const J = db().jobs;
  return { rendering: J.filter(j => j.status === 'rendering').length, waiting: J.filter(j => j.status === 'queued_render').length,
    workers: [...workers.values()].filter(w => Date.now() - w.lastSeen < 60e3).map(w => ({ id: w.id, name: w.name, host: w.host, slots: w.slots, shared: w.shared, jobs: w.jobs, lastSeen: w.lastSeen })) };
}
function seen(b, req) {
  const w = workers.get(b.id) || { id: b.id, jobs: [] };
  Object.assign(w, { name: b.name || w.name || b.id, slots: +b.slots || w.slots || 1, host: (req.socket.remoteAddress || '').replace('::ffff:', ''), lastSeen: Date.now() });
  if (b.root) w.shared = path.resolve(b.root).toLowerCase() === path.resolve(ROOT).toLowerCase();
  workers.set(b.id, w); return w;
}
let lastTick = Date.now();
function expireLeases() {
  const now = Date.now(), gap = now - lastTick; lastTick = now;
  // the PC was asleep (this timer runs every 15 s): every worker was frozen too, so give them a fresh lease instead of
  // throwing their videos back into the queue (that restarted finished videos from scratch)
  if (gap > 60 * 1000) { for (const j of db().jobs.filter(j => j.status === 'rendering' && j.lease)) j.lease.until = now + LEASE_MS; save(); return; }
  for (const j of db().jobs.filter(j => j.status === 'rendering' && j.lease && j.lease.until < now)) {
    j.renderTries = (j.renderTries || 0) + 1;
    j.issue = issueFor(`worker "${j.lease.name}" stopped responding`, j.issue, { tries: j.renderTries, maxTries: MAX_TRIES });
    if (j.renderTries >= MAX_TRIES) hooks.setStatus(j, 'failed', `render failed: worker "${j.lease.name}" stopped responding ${j.renderTries} times`);
    else { hooks.setStatus(j, 'queued_render', `worker "${j.lease.name}" stopped responding; back in the queue`); queued(j); }
    delete j.lease; save();
  }
}

// files a worker on ANOTHER PC needs before it can build: the creator's own media and voice recording, and a character
// video's cast photos, storyboard frames and any clips already made (lib/character/clips.js)
function inputs(j) {
  const dir = path.join(ROOT, 'jobs', j.id), out = [];
  const walk = rel => { const p = path.join(dir, rel); if (!fs.existsSync(p)) return; for (const f of fs.readdirSync(p, { withFileTypes: true })) { const r = rel ? rel + '/' + f.name : f.name; if (f.isDirectory()) walk(r); else out.push(r); } };
  walk('media'); walk('char'); if (j.voiceFile && fs.existsSync(path.join(dir, j.voiceFile))) out.push(j.voiceFile);
  return out;
}
const safeRel = r => { const n = path.posix.normalize(String(r || '').replace(/\\/g, '/')); return n && !n.startsWith('..') && !path.isAbsolute(n) && !n.includes('\0') ? n : null; };

// HTTP API for workers: returns true when it handled the request
export async function handle(req, res, p, readBody, send) {
  if (!p.startsWith('/api/worker/')) return false;
  if (!authOk(req)) { send(res, 403, { error: 'bad worker token' }); return true; }
  const a = p.slice('/api/worker/'.length);
  if (a.startsWith('upload/') && req.method === 'PUT') {   // a remote worker sends back a finished file
    const id = a.slice(7), j = job(id), rel = safeRel(new URL(req.url, 'http://x').searchParams.get('path'));
    if (!j || !rel) { send(res, 400, { error: 'bad upload' }); return true; }
    const f = path.join(ROOT, 'jobs', id, rel); fs.mkdirSync(path.dirname(f), { recursive: true });
    const ws = fs.createWriteStream(f + '.part'); req.pipe(ws); await new Promise((ok, bad) => { ws.on('finish', ok); ws.on('error', bad); });
    fs.renameSync(f + '.part', f); send(res, 200, { ok: true }); return true;
  }
  const b = await readBody(req), w = seen(b, req);
  if (a === 'hello') { send(res, 200, { ok: true, shared: w.shared, serverRoot: ROOT }); return true; }
  if (a === 'claim') {
    const busyIds = [...workers.values()].flatMap(x => x.jobs || []), j = nextJob(busyIds, (w.jobs || []).filter(id => { const x = db().jobs.find(q => q.id === id); return x && x.format === 'long' && x.status === 'rendering'; }).length >= Math.max(1, +settings().longsPerPC || 2)); if (!j) { send(res, 200, { job: null }); return true; }
    // a worker on this PC writes to this disk: a render that runs out of space fails half-way, so it waits (shown on the video) until space is freed
    const full = w.shared && diskTooFull(); if (full) { if (!j.issue || j.issue.code !== 'DISK_FULL') { j.issue = issueFor('ENOSPC: ' + full, j.issue); save(); } send(res, 200, { job: null }); return true; }
    j.lease = { worker: w.id, name: w.name, until: Date.now() + LEASE_MS }; w.jobs = [...new Set([...w.jobs, j.id])];
    startProgress(j); delete j.issue;   // a fresh start: the progress card starts over, the last problem is cleared
    hooks.setStatus(j, 'rendering', `being made on "${w.name}"`);
    const st = settings(), voice = String(j.voice || st.voice || '');
    const { remote, workerToken, ...stOut } = st;   // the dashboard login (salt/hash/secret) and the worker token never leave the studio; worker.js drops workerToken anyway
    let eleven = null; if (!w.shared && voice.startsWith('eleven:')) { try { eleven = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'elevenlabs.json'), 'utf8')); } catch {} }
    // the worker gets its own copy of the job (forceDirect included); the studio's copy forgets forceDirect at once, so an
    // automatic retry after a failure reuses the scenes this build directs instead of directing everything again
    send(res, 200, { job: { ...j }, settings: stOut, eleven, inputs: w.shared ? [] : inputs(j), browsers: +b.browsers || st.renderWorkers || 2 });
    if (j.forceDirect) { delete j.forceDirect; save(); }
    return true;
  }
  if (a === 'heartbeat') {
    const cancel = [];
    for (const id of b.jobs || []) { const j = job(id); if (j && j.status === 'rendering' && j.lease && j.lease.worker === w.id) j.lease.until = Date.now() + LEASE_MS; else cancel.push(id); }
    w.jobs = (b.jobs || []).filter(id => !cancel.includes(id)); send(res, 200, { ok: true, cancel }); return true;
  }
  if (a === 'log') { const j = job(b.jobId); if (j && j.lease && j.lease.worker === w.id) { const L = (b.lines || []).slice(0, 200); for (const l of L) hooks.jlog(j, String(l).slice(0, 400)); progressFromLines(j, L); if (b.progress) progressFromWorker(j, b.progress); j.lease.until = Date.now() + LEASE_MS; j.updatedAt = Date.now(); save(); } send(res, 200, { ok: true }); return true; }
  if (a === 'done') {
    const j = job(b.jobId); w.jobs = w.jobs.filter(x => x !== b.jobId);
    // a finished video is kept even if its lease ran out meanwhile, as long as nobody else has started it again
    const late = j && !b.error && (j.status === 'queued_render' || (j.status === 'rendering' && j.lease && j.lease.worker === w.id));
    if (!j || (!late && (!j.lease || j.lease.worker !== w.id))) { send(res, 200, { ok: false, error: 'not your job any more' }); return true; }
    delete j.lease;
    if (b.error && /eligible paid billing account|prepayment credits are depleted/i.test(String(b.error))) {
      // Google Cloud refuses Gemini for the project's billing account: not a fault of this video. It waits (On hold) and
      // the studio tries again by itself every 30 minutes for 8 hours; nothing made so far is lost (cached)
      j.billingHold = { since: (j.billingHold && j.billingHold.since) || Date.now(), at: Date.now(), tries: ((j.billingHold && j.billingHold.tries) || 0) + 1 };
      j.issue = issueFor(b.error, j.issue, { nextAt: Date.now() + 10 * 60e3, tries: j.billingHold.tries, maxTries: 48 });
      hooks.setStatus(j, 'on_hold', `waiting for Google Cloud billing: Gemini says "Access requires an eligible paid billing account". Check Billing in the Google Cloud console for the Gemini project; the studio tries again by itself every 10 minutes (try ${j.billingHold.tries} of 48)`);
    }
    else if (b.error) {
      j.renderTries = (j.renderTries || 0) + 1; const why = String(b.error).slice(0, 500);
      j.issue = issueFor(b.error, j.issue, { tries: j.renderTries, maxTries: MAX_TRIES });
      // a failed render is tried again by itself (up to MAX_TRIES times) unless the plan itself is blocked
      // a used-up Gemini budget is not retried by itself (it would only stop again): the owner raises it first
      if (j.renderTries < MAX_TRIES && !/Blocked by THEMES|not a Lemo Opuscar/i.test(why) && classify(b.error).code !== 'GEMINI_BUDGET') { hooks.setStatus(j, 'queued_render', `render failed (${why.slice(0, 200)}); making it again by itself (try ${j.renderTries + 1} of ${MAX_TRIES})`); queued(j); }
      else hooks.setStatus(j, 'failed', `render failed${j.renderTries > 1 ? ' ' + j.renderTries + ' times' : ''}: ${why}. Press "Make it again" to retry.`);
    }
    else { j.files = b.files; delete j.renderTries; delete j.billingHold; delete j.issue; delete j.forceDirect; if (j.progress) { j.progress.stage = 'done'; j.progress.waiting = null; j.progress.lastAt = Date.now(); } hooks.onRendered(j); }
    save(); send(res, 200, { ok: true }); return true;
  }
  send(res, 404, { error: 'unknown worker call' }); return true;
}

// the worker on this PC: started with the server, restarted if it crashes, stopped with the server
let local = null, stopping = false;
export function startLocal(port) {
  if (settings().localWorker === false) return;
  const args = [path.join(ROOT, 'worker.js'), '--server', `http://127.0.0.1:${port}`, '--name', 'This PC', '--slots', String(settings().renderSlots || 2), '--parent', String(process.pid)];
  local = spawn(process.execPath, args, { cwd: ROOT, windowsHide: true, env: { ...process.env, HS_WORKER_TOKEN: token() }, stdio: ['ignore', 'pipe', 'pipe'] });
  local.stdout.on('data', d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => hooks.note('worker: ' + l.slice(0, 200))));
  local.stderr.on('data', d => String(d).split(/\r?\n/).filter(x => /error|fail/i.test(x)).forEach(l => hooks.note('worker error: ' + l.slice(0, 200))));
  local.on('exit', c => { local = null; if (!stopping) { hooks.note(`worker on this PC stopped (${c}); restarting in 5 s`); setTimeout(() => startLocal(port), 5000); } });
}
export function restartLocal(port) { if (local) local.kill(); else startLocal(port); }   // the exit handler starts a fresh one
export function stopLocal() { stopping = true; if (local) try { local.kill(); } catch {} }
export function lanAddresses() { return Object.values(os.networkInterfaces()).flat().filter(x => x && x.family === 'IPv4' && !x.internal).map(x => x.address); }
