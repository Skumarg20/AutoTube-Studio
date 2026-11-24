// Google Gemini for the character pipeline: Nano Banana (images) and Omni Flash (video with the character's own voice).
// Two ways in, picked by what is configured (the service account wins when both are set):
//   Vertex AI   - a Google Cloud service account: GOOGLE_APPLICATION_CREDENTIALS in config/.env, or
//                 config/google-service-account.json (billed to that Cloud project)
//   Gemini API  - an AI Studio key: GEMINI_API_KEY in config/.env
// Every paid call goes through one place that checks the budget first, records what it cost, and caches the result on disk,
// so asking again for the same picture or clip (a re-render, a retry, an unchanged storyboard frame) costs nothing.
// Models and budgets: settings (config/settings.json), defaults below.
import fs from 'fs'; import path from 'path'; import crypto from 'crypto';
import { ROOT, settings, today } from './store.js';
import { addCost } from './costs.js';
import * as JC from './jobctx.js';
import { record as health } from './health.js';

const CACHE = path.join(ROOT, 'data', 'gemini-cache');
const LEDGER = path.join(ROOT, 'data', 'gemini-spend.json');

// USD list prices (Gemini pricing, Nov 2026; the same on Vertex AI). Used to keep spending under the budget, not for billing.
const IMAGE_PRICE = { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 };
const VIDEO_PRICE_PER_SECOND = { '360p': 0.023, '720p': 0.0695, '1080p': 0.104, '4k': 0.209 };

const config = () => {
  const s = settings();
  return {
    imageModel: s.geminiImageModel || 'gemini-nano-banana-2.1',
    videoModel: s.geminiVideoModel || 'gemini-omni-1.2-flash',
    perVideo: +s.geminiBudgetPerVideo || 6,
    perDay: +s.geminiBudgetPerDay || 25,
  };
};

export class BudgetError extends Error {}

// ---------- transport: Vertex AI (service account) or the Gemini API (key) ----------
const serviceAccountFile = () => [process.env.GOOGLE_APPLICATION_CREDENTIALS, path.join(ROOT, 'config', 'google-service-account.json')].find(f => f && fs.existsSync(f));
let vertexToken = null;   // { value, until }
async function vertexAuth(sa) {
  if (vertexToken && vertexToken.until > Date.now() + 60e3) return vertexToken.value;
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: sa.token_uri, iat: now, exp: now + 3600 });
  const assertion = unsigned + '.' + crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url');
  const r = await fetch(sa.token_uri, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
  const j = await r.json(); if (!r.ok) throw new Error('Google Cloud sign-in failed: ' + (j.error_description || j.error || r.status));
  vertexToken = { value: j.access_token, until: Date.now() + j.expires_in * 1000 };
  return vertexToken.value;
}
// the Gemini API (AI Studio key) way in: used alone without a service account, and as the second way when Vertex
// refuses the project's billing account (403 "eligible paid billing account")
// The key is read from config/.env on each use, so a key saved in the dashboard (Services) works at once, also in the
// render worker, without a restart.
export function geminiKey() {
  // a GEMINI_API_KEY line in config/.env wins, also when it is empty (the key was removed in the dashboard: no key, not
  // the old one the process started with)
  try { const m = /^[ \t]*GEMINI_API_KEY[ \t]*=[ \t]*["']?([^"'\s]*)/m.exec(fs.readFileSync(path.join(ROOT, 'config', '.env'), 'utf8')); if (m) return m[1].trim(); } catch { }
  return process.env.GEMINI_API_KEY || '';
}
function apiTransport() {
  const key = geminiKey(); if (!key) return null;
  const base = 'https://generativelanguage.googleapis.com/v1beta';
  return { name: 'gemini', base, headers: async () => ({ 'x-goog-api-key': key }), imageUrl: m => `${base}/models/${m}:generateContent`, videoUrl: `${base}/interactions` };
}
function transport() {
  const file = serviceAccountFile();
  if (file) {
    const sa = JSON.parse(fs.readFileSync(file, 'utf8')), base = `https://aiplatform.googleapis.com/v1beta1/projects/${sa.project_id}/locations/global`;
    return { name: 'vertex', headers: async () => ({ Authorization: 'Bearer ' + await vertexAuth(sa) }), imageUrl: m => `${base}/publishers/google/models/${m}:generateContent`, videoUrl: `${base}/interactions` };
  }
  return apiTransport();
}
export const geminiReady = () => !!transport();

// free check of the setup (tools/gemini_check.js, doctor): signs in and asks whether each model is there
export async function geminiStatus() {
  const T = transport(); if (!T) return { ok: false, error: 'not set up: ' + GEMINI_SETUP };
  const out = { via: T.name, ok: true, models: {} };
  try { await T.headers(); } catch (e) { return { ...out, ok: false, error: e.message }; }
  const { imageModel, videoModel } = config();
  for (const m of [imageModel, videoModel]) {
    const url = T.name === 'vertex' ? `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/${m}` : `${T.base}/models/${m}`;
    const r = await fetch(url, { headers: await T.headers() });
    out.models[m] = r.ok ? 'available' : `${r.status} ${(await r.text()).slice(0, 160)}`;
  }
  return out;
}
export const GEMINI_SETUP = 'add a Google Cloud service account (config/google-service-account.json) or GEMINI_API_KEY in config/.env';

// ---------- spend ledger: { days: { "2026-11-18": usd }, jobs: { "<job id>": usd } } ----------
const readLedger = () => { try { return JSON.parse(fs.readFileSync(LEDGER, 'utf8')); } catch { return { days: {}, jobs: {} }; } };
// a file is written whole or not at all (a crash mid-write left an empty ledger or a broken cached clip)
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) { if (i >= 4 || !/EPERM|EACCES|EBUSY/.test(e.code || '')) { try { fs.rmSync(tmp, { force: true }); } catch { } throw e; } const t = Date.now() + 50; while (Date.now() < t); }   // Windows: a reader holds the file a moment
  }
}
// money promised to calls still running in this process: clips made side by side all counted against the same budget
const pending = { days: {}, jobs: {} };
const addPending = (map, k, usd) => { const v = (map[k] || 0) + usd; if (v > 1e-9) map[k] = v; else delete map[k]; };
function reserve(jobId, usd) {
  const L = readLedger(), c = config(), d = today(), dayNow = (L.days[d] || 0) + (pending.days[d] || 0), jobNow = (L.jobs[jobId] || 0) + (jobId && pending.jobs[jobId] || 0);
  if (dayNow + usd > c.perDay) throw new BudgetError(`Gemini budget for today is used up ($${dayNow.toFixed(2)} of $${c.perDay}). Raise "geminiBudgetPerDay" on the Rules page or try tomorrow.`);
  if (jobId && jobNow + usd > c.perVideo) throw new BudgetError(`this video reached its Gemini budget ($${jobNow.toFixed(2)} of $${c.perVideo}). Raise "geminiBudgetPerVideo" on the Rules page to continue.`);
  addPending(pending.days, d, usd); if (jobId) addPending(pending.jobs, jobId, usd);
  let done = false;
  return () => { if (done) return; done = true; addPending(pending.days, d, -usd); if (jobId) addPending(pending.jobs, jobId, -usd); };   // release (after record(), or when the call failed)
}
function record(jobId, usd) {
  const L = readLedger(); L.days[today()] = +((L.days[today()] || 0) + usd).toFixed(4);
  if (jobId) L.jobs[jobId] = +((L.jobs[jobId] || 0) + usd).toFixed(4);
  writeAtomic(LEDGER, JSON.stringify(L, null, 1));
}
export const spentOn = jobId => readLedger().jobs[jobId] || 0;

// ---------- HTTP ----------
// Vertex refuses some calls at random with 403 "eligible paid billing account" (measured 2026-11-23: the global path
// refused 12 of 12, the "us" path about half, "eu" most). A refused call costs nothing, so the same request is tried
// again on the next path: global -> us -> eu -> global ... A path that does not have the model (404) is dropped.
function routesOf(T, url) {
  const m = T.name === 'vertex' && /^https:\/\/aiplatform\.googleapis\.com\/(v1beta1\/projects\/[^/]+\/locations\/)global\/(.*)$/.exec(url);
  if (!m) return [url];
  if (/^interactions/.test(m[2])) return ['global', 'us', 'eu'].map(l => `https://aiplatform.googleapis.com/${m[1]}${l}/${m[2]}`);
  return [url, ...['us', 'eu'].map(l => `https://aiplatform.${l}.rep.googleapis.com/${m[1]}${l}/${m[2]}`)];
}
const BILLING_TRIES = 18;
// every wait (billing refusal, quota) is told to whoever listens: the cast step shows it in the job log
import { EventEmitter } from 'events';
export const geminiWaits = new EventEmitter();
const isBilling = (status, text) => status === 403 && /eligible paid billing/i.test(text);
// Google counts REFUSED calls against the per-minute quota too (measured 2026-11-23: 5 billing refusals, then 429). So
// every request to a model, from every video being made, waits for a free start: at most RATE starts a minute per
// model. Fast retries from several clips at once used up the quota and turned every later try into a 429.
const RATE = { video: 3, other: 10 }, starts = new Map();
async function startSlot(key, perMinute) {
  for (;;) {
    const now = Date.now(), l = (starts.get(key) || []).filter(t => now - t < 60e3); starts.set(key, l);
    if (l.length < perMinute) { l.push(now); return; }
    await JC.sleepChecked(l[0] + 60e3 - now + 250);   // a video put on hold stops waiting at once
  }
}
// tests (HS_FAKE_ERROR=GOOGLE_BILLING or GOOGLE_QUOTA): Google's answer is faked, nothing is sent and nothing is paid
const FAKE = { GOOGLE_BILLING: [403, '{"error":{"code":403,"message":"Access requires an eligible paid billing account in a supported region, subject to our terms and policies.","status":"PERMISSION_DENIED"}}'],
  GOOGLE_QUOTA: [429, '{"error":{"message":"Quota exceeded for aiplatform.googleapis.com/global_generate_content_requests_per_minute_per_project_per_base_model with base model: gemini-omni-1.2-flash.","code":"too_many_requests"}}'] };
const fakeFetch = () => { const f = FAKE[process.env.HS_FAKE_ERROR]; return f && { ok: false, status: f[0], text: async () => f[1] }; };
// which service a call belongs to, for lib/health.js
const serviceOf = (T, video) => T.name === 'gemini' ? 'gemini-key' : video ? 'gemini-video' : 'gemini-image';
const MAX_WAIT_MS = 45 * 60e3;   // one request keeps trying for at most 45 minutes, then the video goes On hold
// with an AI Studio key, Vertex gets only KEY_AFTER billing refusals before the request goes through the key; after that
// every call of this process starts on the key for VERTEX_PAUSE_MS (Vertex refuses in streaks)
const KEY_AFTER = 3, VERTEX_PAUSE_MS = 30 * 60e3, KEY_BILLING_WAIT_MS = 8e3;
let vertexBillingUntil = 0;
// a dropped connection (not an answer from Google): tried again a few times.
// A POST (a paid generation) is tried again ONLY when the connection never opened: once it was sent, Google may already
// have made (and billed) it, so a reset, a "fetch failed" or a headers/body timeout is reported, not sent a second time.
const netCode = e => String((e && (e.code || (e.cause && (e.cause.code || (e.cause.cause && e.cause.cause.code))))) || '');
const NEVER_SENT = /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT)$/;
const isNetError = (e, method = 'GET') => method === 'POST' ? NEVER_SENT.test(netCode(e))
  : (e instanceof TypeError && /fetch failed/i.test(e.message)) || /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT/.test(netCode(e));
async function call(T, method, url0, body, { timeoutMs = 120e3, raw = false, tries = BILLING_TRIES } = {}) {
  let routes = routesOf(T, url0), ri = 0, billing = 0, quota = 0, server = 0, net = 0; const began = Date.now();
  const video = /\/interactions$/.test(url0), key = video ? 'video:' + (body && body.model) : url0.replace(/^.*\/models\//, 'model:');
  for (let attempt = 1; ; attempt++) {
    const url = routes[ri % routes.length];
    JC.check();   // the video was put on hold: stop asking Google
    if (T.name === 'vertex' && method === 'POST') await startSlot(key, video ? RATE.video : RATE.other);
    // the request stops at the timeout, or at once when this video is put on hold or removed (lib/jobctx.js)
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), timeoutMs), jobSignal = JC.signal(), onCancel = () => ac.abort();
    if (jobSignal) jobSignal.addEventListener('abort', onCancel, { once: true });
    try {
      const r = (method === 'POST' && fakeFetch()) || await fetch(url, { method, signal: ac.signal, headers: { ...await T.headers(), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      if (r.ok) { if (method === 'POST') health(serviceOf(T, video), true); return raw ? Buffer.from(await r.arrayBuffer()) : await r.json(); }
      const text = (await r.text()).slice(0, 400);
      if (method === 'POST' && (isBilling(r.status, text) || r.status === 429 || r.status >= 500)) health(serviceOf(T, video), false, isBilling(r.status, text) ? 'GOOGLE_BILLING' : r.status === 429 ? 'GOOGLE_QUOTA' : 'GOOGLE_SERVER');
      // 429 = the project's per-minute quota: wait it out (up to about 7 minutes); a server error: two more tries.
      // Vertex sometimes refuses single calls with "eligible paid billing account" while calls next to them pass: a short
      // wait and up to 3 more tries; when billing is really off every try fails and the error reaches the owner.
      // this path lacks the model (404), or the model takes only the global path (400 "Unsupported location", Omni Flash)
      if ((r.status === 404 || (r.status === 400 && /unsupported location|only supports global/i.test(text))) && routes.length > 1 && url !== routes[0]) { routes = routes.filter(u => u !== url); continue; }
      if (isBilling(r.status, text)) {
        ++billing;
        // an AI Studio key is set: do not wait out Vertex for 45 minutes, hand the request to the key (generate())
        if (T.name === 'vertex' && billing >= KEY_AFTER && apiTransport()) { vertexBillingUntil = Date.now() + VERTEX_PAUSE_MS; throw new Error(`Gemini (${T.name}) ${r.status}: ${text}`); }
        if (billing < tries && Date.now() - began < MAX_WAIT_MS) {
          geminiWaits.emit('wait', 'billing'); ri++;
          if (T.name !== 'vertex') await JC.sleepChecked(KEY_BILLING_WAIT_MS);   // the key has no start slots: space the tries here
          continue;
        }   // the start slots space the tries   // slow enough not to use up the per-minute quota
        throw new Error(`Gemini (${T.name}) ${r.status}: ${text}`);
      }
      // each kind of refusal counts its own tries (billing refusals must not use up the quota waits)
      if (r.status === 429 && (++quota < 8 || Date.now() - began < MAX_WAIT_MS)) { geminiWaits.emit('wait', 'quota'); await JC.sleepChecked(60e3); continue; }   // a full minute: the quota window
      if (r.status >= 500 && ++server < 3) { await JC.sleepChecked(20e3 * server); continue; }
      throw new Error(`Gemini (${T.name}) ${r.status}: ${text}`);
    } catch (e) {
      if (e.cancelled) throw e;
      if (e.name === 'AbortError') { JC.check(); throw new Error(`Gemini did not answer within ${Math.round(timeoutMs / 1000)} s`); }   // put on hold: the hold, not a timeout
      if (isNetError(e, method) && ++net < 3) { await JC.sleepChecked(5e3 * net); continue; }
      throw e;
    } finally { clearTimeout(timer); if (jobSignal) jobSignal.removeEventListener('abort', onCancel); }
  }
}
const inlineImage = file => ({ data: fs.readFileSync(file).toString('base64'), mime: /\.png$/i.test(file) ? 'image/png' : 'image/jpeg' });
const digest = s => crypto.createHash('sha1').update(s).digest('hex');

// one paid generation: cached by everything that shapes the result, budget-checked, recorded
const inflight = new Map();   // cache file -> the paid call making it now: the same request asked twice at once is paid once
async function generate({ request, usd, jobId, out, produce }) {
  const T0 = transport(); if (!T0) throw new Error('Gemini is not set up: ' + GEMINI_SETUP);
  const cached = path.join(CACHE, digest(JSON.stringify(request)) + path.extname(out));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const what = request.seconds ? `video clip ${request.resolution}` : `picture ${request.size}`, units = request.seconds ? { units: request.seconds, unit: 's' } : { units: 1, unit: 'picture' };
  // a cached file that is empty (or a "clip" under 1 KB) was cut short: thrown away and made again
  const hit = () => { try { if (fs.statSync(cached).size >= (request.seconds ? 1024 : 1)) return true; fs.rmSync(cached, { force: true }); } catch { } return false; };
  const reuse = () => { fs.copyFileSync(cached, out); addCost({ job: jobId, service: 'gemini', item: what + ' (reused)', usd: 0, saved: usd, ...units }); return { file: out, usd: 0, cached: true }; };
  if (hit()) return reuse();
  while (inflight.has(cached)) { try { await inflight.get(cached); } catch { } JC.check(); if (hit()) return reuse(); }
  const p = (async () => {
    const release = reserve(jobId, usd);
    try {
      // Vertex refused billing a moment ago and a key is set: start on the key
      const T = T0.name === 'vertex' && Date.now() < vertexBillingUntil && apiTransport() || T0;
      let bytes;
      try { bytes = await produce(T); }
      catch (e) {
        if (T !== T0 && !e.cancelled && !/eligible paid billing/i.test(e.message)) vertexBillingUntil = 0;   // the key itself failed: the next call asks Vertex first again
        const alt = T.name === 'vertex' && /eligible paid billing/i.test(e.message) && apiTransport();
        if (!alt) throw e;
        // Vertex billing refused: the same request through the Gemini API key. When that fails too, the error still starts
        // with Google's billing answer (lib/workers.js puts the video On hold on it)
        try { bytes = await produce(alt); }
        catch (e2) { if (e2.cancelled) throw e2; throw new Error(`${e.message} | AI Studio key also failed: ${e2.message}`); }
      }
      writeAtomic(cached, bytes); fs.copyFileSync(cached, out);
      record(jobId, usd); addCost({ job: jobId, service: 'gemini', item: what, usd, ...units, note: request.model });
      return { file: out, usd, cached: false };
    } finally { release(); }
  })().finally(() => inflight.delete(cached));
  inflight.set(cached, p);
  return p;
}

// Nano Banana: a still image from a prompt and optional reference images (the character sheet keeps the face the same)
// take: 0 = the first try; a higher number asks again for the same thing (a retake the owner asked for)
export function generateImage({ prompt, refs = [], aspect = '9:16', size = '2K', take = 0, jobId = null, out }) {
  const { imageModel } = config(), images = refs.map(inlineImage);
  const request = { model: imageModel, prompt, aspect, size, refs: images.map(i => digest(i.data)), ...(take ? { take } : {}) };
  return generate({ request, usd: IMAGE_PRICE[size] || IMAGE_PRICE['2K'], jobId, out, produce: async T => {
    const contents = [{ role: 'user', parts: [...images.map(i => ({ inline_data: { mime_type: i.mime, data: i.data } })), { text: prompt }] }];
    let res;
    try { res = await call(T, 'POST', T.imageUrl(imageModel), { contents, generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspect, imageSize: size } } }, { tries: 6 }); }
    catch (e) {
      if (T.name !== 'vertex' || !/eligible paid billing/i.test(e.message) || apiTransport()) throw e;   // with a key, generate() goes to the key instead
      res = await regionalImage(T, contents, aspect);   // Google billing refused the global path: the regional image model
    }
    const part = (res.candidates?.[0]?.content?.parts || []).find(p => p.inlineData || p.inline_data);
    if (!part) throw new Error('Nano Banana returned no image' + (res.candidates?.[0]?.finishReason ? ` (${res.candidates[0].finishReason})` : ''));
    return Buffer.from((part.inlineData || part.inline_data).data, 'base64');
  } });
}

// the previous Nano Banana on the regional Vertex paths (Google's billing check refuses fewer calls there)
const REGIONAL_IMAGE = 'gemini-2.5-flash-image', REGIONS = ['us-central1', 'us-east4', 'europe-west4', 'us-west1'];
async function regionalImage(T, contents, aspect) {
  const sa = JSON.parse(fs.readFileSync(serviceAccountFile(), 'utf8'));
  let last;
  for (let i = 0; i < 24; i++) {
    const loc = REGIONS[i % REGIONS.length];
    const url = `https://${loc}-aiplatform.googleapis.com/v1beta1/projects/${sa.project_id}/locations/${loc}/publishers/google/models/${REGIONAL_IMAGE}:generateContent`;
    try { return await call(T, 'POST', url, { contents, generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspect } } }, { tries: 1 }); }
    catch (e) { last = e; if (!/eligible paid billing/i.test(e.message)) throw e; await JC.sleepChecked(Math.min(1500 * (i + 1), 10e3)); }
  }
  throw last;
}

// Omni Flash: a clip with sound (the character speaks the dialogue in the prompt) from a first frame and reference images
export function generateVideo({ prompt, images = [], aspect = '9:16', seconds = 8, resolution = '720p', take = 0, jobId = null, out }) {
  const { videoModel } = config(), inputs = images.map(inlineImage);
  const request = { model: videoModel, prompt, aspect, seconds, resolution, images: inputs.map(i => digest(i.data)), ...(take ? { take } : {}) };
  return generate({ request, usd: seconds * (VIDEO_PRICE_PER_SECOND[resolution] || VIDEO_PRICE_PER_SECOND['720p']), jobId, out, produce: async T => {
    const vertex = T.name === 'vertex';   // Vertex returns the clip inline; the Gemini API stores it as a file to download
    const format = { type: 'video', aspect_ratio: aspect, duration: `${seconds}s`, resolution, delivery: vertex ? 'inline' : 'uri' };
    // Vertex: start the clip in the background, then fetch it. For this account Google refuses Omni ("eligible paid billing
    // account") on almost every blocking call (0 of 9 on 2026-11-24), but about 1 background clip in 4 goes through; a
    // refusal arrives in ~10 s and costs nothing, so a refused clip is simply started again (the start slots space the tries)
    const body = {
      model: videoModel, store: vertex, background: vertex, ...(vertex ? {} : { stream: false }),
      input: [{ type: 'text', text: prompt }, ...inputs.map(i => ({ type: 'image', data: i.data, mime_type: i.mime }))],
      response_format: vertex ? [format] : format,
    };
    let res; const began = Date.now();
    for (let bgTry = 1; ; bgTry++) {
      res = await call(T, 'POST', T.videoUrl, body, { timeoutMs: vertex ? 120e3 : 15 * 60e3, tries: 150 });   // Omni Flash is global-only: patient with billing refusals
      if (!vertex || !res.id || res.status === 'completed' || !res.status) break;
      const until = Date.now() + 20 * 60e3;
      while (/in_progress|queued|pending|running/i.test(res.status || '')) {
        if (Date.now() > until) throw new Error(`Omni Flash clip ${res.id} was still being made after 20 minutes`);
        await JC.sleepChecked(5000);   // a video put on hold stops waiting at once
        res = await call(T, 'GET', `${T.videoUrl}/${res.id}`, null, { timeoutMs: 120e3 });
      }
      if (res.status === 'completed') { if (bgTry > 1) health(serviceOf(T, true), true); break; }
      const why = (res.errors || []).map(e => `${e.code || ''}: ${e.message || ''}`).join('; ') || res.status || 'failed';
      if (/eligible paid billing/i.test(why)) {
        health(serviceOf(T, true), false, 'GOOGLE_BILLING');
        if (bgTry < 150 && Date.now() - began < MAX_WAIT_MS) { geminiWaits.emit('wait', 'billing'); continue; }
        throw new Error(`Gemini (vertex) 403: ${why}`);   // worded like a blocking refusal, so the billing hold and the key fallback still apply
      }
      throw new Error(`Omni Flash ${res.status}: ${why.slice(0, 300)}`);
    }
    const video = (res.steps || []).filter(s => s.type === 'model_output').flatMap(s => s.content || []).find(c => c.type === 'video');
    if (!video) throw new Error('Omni Flash returned no video' + (res.status ? ` (status ${res.status})` : ''));
    if (video.data) return Buffer.from(video.data, 'base64');
    const fileId = /files\/[^/?:]+/.exec(video.uri || '')?.[0];
    if (!fileId) throw new Error('Omni Flash returned neither video data nor a file uri');
    for (let i = 0; i < 60; i++) {   // Gemini API: the file becomes downloadable once it is ACTIVE
      const f = await call(T, 'GET', `${T.base}/${fileId}`);
      if (f.state === 'FAILED') throw new Error('Omni Flash could not store the video');
      if (f.state === 'ACTIVE') return call(T, 'GET', `${T.base}/${fileId}:download?alt=media`, null, { raw: true, timeoutMs: 5 * 60e3 });
      await new Promise(r => setTimeout(r, 5000));
    }
    throw new Error('Omni Flash video was not ready after 5 minutes');
  } });
}
