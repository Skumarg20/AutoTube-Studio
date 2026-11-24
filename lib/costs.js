// Cost tracker: every paid (or metered) call the studio makes is written to data/spend-log.jsonl, one JSON row each:
//   { t, job, service: gemini | claude | elevenlabs, item, usd, billed, units, unit, saved?, note? }
//   billed=false: not charged per use (Claude on the subscription login: usd is what the same call would cost on the API)
//   saved: a result reused from the cache (Gemini): what it would have cost
// The job comes from the running build (lib/jobctx.js) when the caller does not name it. costReport() turns the rows into
// the Costs page: totals, per month, per video, per service and item, with filters. Gemini spend from before this log
// existed (data/gemini-spend.json totals) shows as "earlier (no item detail)".
import fs from 'fs'; import path from 'path';
import { ROOT } from './store.js';
import * as JC from './jobctx.js';

const LOG = path.join(ROOT, 'data', 'spend-log.jsonl'), LEDGER = path.join(ROOT, 'data', 'gemini-spend.json');
export const SERVICES = { gemini: 'Gemini (pictures, clips)', claude: 'Claude (writing, directing, editing)', elevenlabs: 'ElevenLabs (voice)' };

export function addCost(e) {
  try {
    const st = JC.current(), r = (x, n = 4) => +(+x || 0).toFixed(n);
    const row = { t: Date.now(), job: e.job ?? (st && st.jobId) ?? null, service: e.service, item: e.item, usd: r(e.usd), billed: e.billed !== false, ...(e.units != null ? { units: r(e.units, 2), unit: e.unit } : {}), ...(e.saved ? { saved: r(e.saved) } : {}), ...(e.note ? { note: String(e.note).slice(0, 120) } : {}) };
    fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, JSON.stringify(row) + '\n');
  } catch { /* the tracker never stops a video */ }
}

export function readCosts() {
  try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}

const dayOf = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const add = (o, k, v) => { o[k] = +((o[k] || 0) + v).toFixed(4); };

// jobs: [{ id, title, channel, flowId, format, status, pipeline, at }]; filters: from, to (YYYY-MM-DD), channel (flow id),
// service, format, pipeline, job
export function costReport(jobs, f = {}) {
  const meta = new Map(jobs.map(j => [j.id, j])), rows = readCosts();
  // Gemini spend recorded before the item log: the per-video totals, minus what the log already explains
  let ledger = { jobs: {} }; try { ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8')); } catch { }
  const logged = {}; for (const r of rows) if (r.service === 'gemini' && r.billed && r.job) add(logged, r.job, r.usd);
  for (const [id, usd] of Object.entries(ledger.jobs || {})) { const rest = usd - (logged[id] || 0); if (rest > 0.005) rows.push({ t: (meta.get(id) || {}).at || Date.now(), job: id, service: 'gemini', item: 'earlier (no item detail)', usd: +rest.toFixed(4), billed: true }); }
  const keep = r => { const m = meta.get(r.job) || {}, d = dayOf(r.t);
    return (!f.from || d >= f.from) && (!f.to || d <= f.to) && (!f.service || r.service === f.service) && (!f.job || r.job === f.job)
      && (!f.channel || (f.channel === 'none' ? !m.flowId : m.flowId === f.channel)) && (!f.format || m.format === f.format) && (!f.pipeline || (m.pipeline || 'classic') === f.pipeline); };
  const sel = rows.filter(keep).sort((a, b) => a.t - b.t);
  const totals = { spent: 0, saved: 0, claudeValue: 0, byService: {} }, months = {}, videos = {}, items = {};
  for (const r of sel) {
    const mo = dayOf(r.t).slice(0, 7), M = months[mo] = months[mo] || { month: mo, spent: 0, saved: 0, claudeValue: 0, byService: {}, videos: new Set() };
    const key = r.job || 'studio', V = videos[key] = videos[key] || { id: r.job, spent: 0, saved: 0, claudeValue: 0, byService: {}, items: {}, first: r.t, last: r.t };
    V.last = r.t; if (r.job) M.videos.add(r.job);
    if (r.billed) { totals.spent += r.usd; M.spent += r.usd; V.spent += r.usd; add(totals.byService, r.service, r.usd); add(M.byService, r.service, r.usd); add(V.byService, r.service, r.usd); }
    else { totals.claudeValue += r.usd; M.claudeValue += r.usd; V.claudeValue += r.usd; }
    if (r.saved) { totals.saved += r.saved; M.saved += r.saved; V.saved += r.saved; }
    const ik = `${r.service}|${r.item}`, I = items[ik] = items[ik] || { service: r.service, item: r.item, n: 0, usd: 0, saved: 0, units: 0, unit: r.unit || '', billed: r.billed };
    I.n++; I.usd += r.usd; I.saved += r.saved || 0; I.units += r.units || 0;
    const vi = V.items[ik] = V.items[ik] || { service: r.service, item: r.item, n: 0, usd: 0, saved: 0, units: 0, unit: r.unit || '', billed: r.billed };
    vi.n++; vi.usd += r.usd; vi.saved += r.saved || 0; vi.units += r.units || 0;
  }
  const fix = x => +(+x).toFixed(2), clean = o => ({ ...o, usd: fix(o.usd), saved: fix(o.saved), units: +(+o.units).toFixed(1) });
  const vids = Object.values(videos).map(v => { const m = meta.get(v.id) || {}; return { id: v.id, title: v.id ? m.title || v.id : 'Studio (ideas, research, not tied to a video)', channel: m.channel || '', flowId: m.flowId || null, format: m.format || '', pipeline: m.pipeline || '', status: m.status || '', spent: fix(v.spent), saved: fix(v.saved), claudeValue: fix(v.claudeValue), byService: Object.fromEntries(Object.entries(v.byService).map(([k, x]) => [k, fix(x)])), items: Object.values(v.items).map(clean).sort((a, b) => b.usd - a.usd), first: v.first, last: v.last }; }).sort((a, b) => b.last - a.last);
  const made = vids.filter(v => v.id && v.spent > 0);
  return {
    filters: f, services: SERVICES,
    totals: { spent: fix(totals.spent), saved: fix(totals.saved), claudeValue: fix(totals.claudeValue), byService: Object.fromEntries(Object.entries(totals.byService).map(([k, x]) => [k, fix(x)])), videos: made.length, perVideo: made.length ? fix(made.reduce((a, v) => a + v.spent, 0) / made.length) : 0 },
    months: Object.values(months).map(m => ({ ...m, spent: fix(m.spent), saved: fix(m.saved), claudeValue: fix(m.claudeValue), byService: Object.fromEntries(Object.entries(m.byService).map(([k, x]) => [k, fix(x)])), videos: m.videos.size })).sort((a, b) => b.month.localeCompare(a.month)),
    items: Object.values(items).map(clean).sort((a, b) => b.usd - a.usd),
    videos: vids,
  };
}

// the same report as CSV rows (one per video and item)
export function costCsv(rep) {
  const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`, out = ['video id,title,channel,format,service,item,count,units,unit,usd,billed,saved usd'];
  for (const v of rep.videos) for (const i of v.items) out.push([q(v.id || 'studio'), q(v.title), q(v.channel), q(v.format), i.service, q(i.item), i.n, i.units, i.unit, i.usd, i.billed ? 'yes' : 'no (subscription)', i.saved].join(','));
  return out.join('\n');
}
