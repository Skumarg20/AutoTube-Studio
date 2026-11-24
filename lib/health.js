// Health of the outside services the studio depends on, measured from the studio's own real calls (no extra
// requests): every call records ok / refused with an error code. The server and the render worker are separate
// processes on the same disk, so the record is a small shared file: data/health.jsonl, one event per line.
//   record(service, ok, code)  - after each real call (lib/gemini.js, lib/v2/voice.js, lib/claude.js)
//   summary()                  - per service: state, calls passed in the last 15 minutes, since when it fails
//   banner(jobs)               - the one line the dashboard shows on every page while a service keeps failing
import fs from 'fs'; import path from 'path';
import { ROOT } from './store.js';

const FILE = path.join(ROOT, 'data', 'health.jsonl');
const WINDOW = 15 * 60e3, KEEP = 24 * 3600e3;
export const SERVICES = {
  'gemini-video': { name: 'Google Gemini · video clips', sub: 'Omni Flash on Vertex AI (global)', affects: 'character video clips' },
  'gemini-image': { name: 'Google Gemini · pictures', sub: 'Nano Banana, with a regional backup model', affects: 'character photos and frames' },
  'gemini-key': { name: 'Gemini API key (AI Studio)', sub: 'Second route when Vertex refuses', affects: '' },
  elevenlabs: { name: 'ElevenLabs · voices', sub: 'Narrator voice', affects: 'ElevenLabs voices (built-in voices are used instead)' },
  claude: { name: 'Claude · plans and scenes', sub: 'Writes plans, scripts and scenes', affects: 'plans and scenes' },
};

// the file is never rewritten (the other process may be appending): past CAP it is renamed to health.jsonl.1 (the
// older half, replacing the one before) and a new file starts; events() reads both
const OLD = FILE + '.1', CAP = 512 * 1024;
export function record(service, ok, code = '') {
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.appendFileSync(FILE, JSON.stringify({ t: Date.now(), s: service, ok: !!ok, c: code || undefined }) + '\n'); } catch { }
  try { if (fs.statSync(FILE).size > CAP) fs.renameSync(FILE, OLD); } catch { }   // another process rotated it first, or Windows holds it: next time
}

const parse = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const stamp = f => { try { const s = fs.statSync(f); return s.mtimeMs + ':' + s.size; } catch { return '-'; } };
let cache = { at: 0, ev: [], key: '' };
function events() {
  const now = Date.now();
  if (now - cache.at < 3000) return cache.ev;
  const key = stamp(OLD) + '|' + stamp(FILE);
  if (key !== cache.key) cache.all = [...parse(OLD), ...parse(FILE)];   // read again only when a file changed
  cache = { at: now, key, all: cache.all, ev: cache.all.filter(e => now - e.t < KEEP) };
  return cache.ev;
}

// state: ok | slow | refusing | idle (no calls lately) | unset | off
export function summary(extra = {}) {
  const now = Date.now(), ev = events(), out = {};
  for (const [id, meta] of Object.entries(SERVICES)) {
    const mine = ev.filter(e => e.s === id), recent = mine.filter(e => now - e.t < WINDOW);
    const passed = recent.filter(e => e.ok).length, total = recent.length, last = mine[mine.length - 1] || null;
    const codes = {}; for (const e of recent) if (!e.ok && e.c) codes[e.c] = (codes[e.c] || 0) + 1;
    const topCode = Object.entries(codes).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    let state = 'idle';
    if (total >= 3) state = passed / total >= 0.8 ? 'ok' : passed / total >= 0.3 ? 'slow' : 'refusing';
    else if (total) state = passed === total ? 'ok' : 'slow';
    else if (last) state = last.ok ? 'ok' : 'idle';
    // since when it has been failing: the start of the current run of failures (an ok in between ends it)
    let since = null; for (let i = mine.length - 1; i >= 0 && !mine[i].ok; i--) since = mine[i].t;
    out[id] = { id, ...meta, state, passed, total, code: topCode, since: state === 'refusing' || state === 'slow' ? since : null, lastAt: last ? last.t : null, lastOk: last ? last.ok : null, ...(extra[id] || {}) };
  }
  return out;
}

// the banner: a service failing most calls for at least 3 calls in a row, and what it holds up
export function banner(jobs = [], sum = summary()) {
  const bad = Object.values(sum).filter(s => s.state === 'refusing' && s.affects);
  return bad.map(s => {
    const waiting = jobs.filter(j => j.issue && j.issue.service && s.id.startsWith(j.issue.service) && ['on_hold', 'rendering', 'queued_render', 'failed'].includes(j.status)).length;
    return { service: s.id, code: s.code, title: s.id === 'gemini-video' ? 'Google is refusing character video clips for this account' : `${s.name} is failing`,
      text: `${waiting ? `${waiting} video${waiting > 1 ? 's are' : ' is'} waiting, and the studio keeps trying by itself. ` : ''}Affected: ${s.affects}. Everything else still works.`,
      since: s.since, passed: s.passed, total: s.total };
  });
}
