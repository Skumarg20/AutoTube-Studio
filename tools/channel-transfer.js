// Move ONE channel (its settings, videos in whatever state they are, ideas, script-agent memory, saved characters and
// brand kit) from this studio to another one, merged into the other studio's data: its other channels are not touched.
//   node tools/channel-transfer.js export <flowId> <folder>          on the source PC (studio may run)
//   node tools/channel-transfer.js import <folder> [--dry-run]       on the target PC, with the studio STOPPED
// A video that exists on both sides keeps the newer copy (updatedAt). Before importing, data/db.json, data/characters.json
// and config/elevenlabs.json are copied to data/backups/before-import-<time>/. The bundle folder holds API keys
// (ElevenLabs): delete it after the import.
import '../lib/env.js';
import fs from 'fs'; import path from 'path'; import http from 'http';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = (...a) => path.join(ROOT, ...a);
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJSON = (f, v) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };
function copyDir(from, to, skip = () => false) {
  let n = 0; if (!fs.existsSync(from)) return 0;
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (skip(a, e)) continue;
    if (e.isDirectory()) n += copyDir(a, b, skip);
    else { fs.mkdirSync(to, { recursive: true }); fs.copyFileSync(a, b); n++; }
  }
  return n;
}
const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');

function doExport(flowId, out) {
  const db = readJSON(P('data', 'db.json'), null); if (!db) throw new Error('data/db.json not found');
  const flow = (db.flows || []).find(f => f.id === flowId); if (!flow) throw new Error(`no channel ${flowId} here`);
  const jobs = db.jobs.filter(j => j.flowId === flowId);
  const ideaRuns = (db.ideaRuns || []).filter(r => r.flowId === flowId);
  const sa = db.scriptAgent || {}, scriptAgent = { config: (sa.flows || {})[flowId] || null, history: (sa.history || []).filter(h => h.flowId === flowId) };
  const characters = readJSON(P('data', 'characters.json'), []).filter(c => c.channel === flowId);
  const el = readJSON(P('config', 'elevenlabs.json'), null);
  const usedVoices = new Set([flow.voice, ...jobs.map(j => j.voice)].filter(v => /^eleven:/.test(v || '')).map(v => v.slice(7)));
  fs.mkdirSync(path.join(out, 'files'), { recursive: true });
  let files = 0;
  for (const j of jobs) files += copyDir(P('jobs', j.id), path.join(out, 'files', 'jobs', j.id), (a, e) => e.isDirectory() && e.name === 'out' && path.dirname(a) === P('jobs', j.id));   // out/ = work files, made again
  for (const c of characters) if (c.photo && fs.existsSync(P('data', 'characters', c.photo))) { fs.mkdirSync(path.join(out, 'files', 'data', 'characters'), { recursive: true }); fs.copyFileSync(P('data', 'characters', c.photo), path.join(out, 'files', 'data', 'characters', c.photo)); files++; }
  const kit = flow.brandKit && !path.isAbsolute(flow.brandKit) ? flow.brandKit.replace(/\\/g, '/') : null;
  if (kit && fs.existsSync(P(kit))) files += copyDir(P(kit), path.join(out, 'files', kit));
  const refs = P('data', 'references', flowId + '.md'); if (fs.existsSync(refs)) { fs.mkdirSync(path.join(out, 'files', 'data', 'references'), { recursive: true }); fs.copyFileSync(refs, path.join(out, 'files', 'data', 'references', flowId + '.md')); files++; }
  const bundle = { version: 1, at: new Date().toISOString(), flowId, flow, jobs, ideaRuns, scriptAgent, characters,
    eleven: el ? { apiKey: el.apiKey || '', voices: (el.voices || []).filter(v => usedVoices.has(v.id) || /ranbir|ruhaan|raju|parveen|anil|brian/i.test(v.name)) } : null };
  writeJSON(path.join(out, 'bundle.json'), bundle);
  console.log(`exported "${flow.name}": ${jobs.length} videos, ${ideaRuns.length} idea lists, ${scriptAgent.history.length} agent scripts, ${characters.length} characters, ${files} files -> ${out}`);
}

const studioUp = () => new Promise(r => { const q = http.get({ host: '127.0.0.1', port: +process.env.PORT || 4747, path: '/healthz', timeout: 2500 }, s => { s.resume(); r(true); }); q.on('error', () => r(false)); q.on('timeout', () => { q.destroy(); r(false); }); });

async function doImport(dir, dry) {
  const b = readJSON(path.join(dir, 'bundle.json'), null); if (!b || b.version !== 1) throw new Error('bundle.json not found or not a channel bundle');
  if (!dry && await studioUp()) throw new Error('the studio is running here: stop it first (deploy\\stop-studio.ps1), then import');
  const dbFile = P('data', 'db.json'), db = readJSON(dbFile, null); if (!db) throw new Error('data/db.json not found: is this the studio folder?');
  db.jobs ||= []; db.flows ||= []; db.ideaRuns ||= [];
  const report = [];
  // the channel: the bundle's settings, but the target keeps its own on/off switch
  const fi = db.flows.findIndex(f => f.id === b.flowId);
  if (fi >= 0) { const was = db.flows[fi]; db.flows[fi] = { ...b.flow, enabled: was.enabled }; report.push(`channel "${b.flow.name}": updated (on/off kept: ${was.enabled ? 'on' : 'off'})`); }
  else { db.flows.push({ ...b.flow, enabled: false }); report.push(`channel "${b.flow.name}": added (off; turn it on in Channels when ready)`); }
  // videos: newer copy wins
  const take = [], keep = [];
  for (const j of b.jobs) {
    const k = db.jobs.findIndex(x => x.id === j.id);
    if (k < 0) { db.jobs.push(j); take.push(j.id); continue; }
    if (db.jobs[k].flowId !== b.flowId) { keep.push(`${j.id} (id used by another channel here: skipped)`); continue; }
    if ((db.jobs[k].updatedAt || 0) > (j.updatedAt || 0)) { keep.push(`${j.id} (newer here: kept)`); continue; }
    db.jobs[k] = j; take.push(j.id);
  }
  report.push(`videos: ${take.length} imported${keep.length ? `, ${keep.length} kept as they are here: ${keep.join('; ')}` : ''}`);
  for (const r of b.ideaRuns) { const k = db.ideaRuns.findIndex(x => x.id === r.id); if (k >= 0) db.ideaRuns[k] = r; else db.ideaRuns.push(r); }
  report.push(`idea lists: ${b.ideaRuns.length}`);
  db.scriptAgent ||= { flows: {}, history: [] }; db.scriptAgent.flows ||= {}; db.scriptAgent.history ||= [];
  if (b.scriptAgent.config) db.scriptAgent.flows[b.flowId] = { ...b.scriptAgent.config, on: !!(db.scriptAgent.flows[b.flowId] || {}).on };
  const seen = new Set(db.scriptAgent.history.map(h => h.flowId + '|' + h.at + '|' + h.title));
  let nh = 0; for (const h of b.scriptAgent.history) if (!seen.has(h.flowId + '|' + h.at + '|' + h.title)) { db.scriptAgent.history.push(h); nh++; }
  report.push(`script agent memory: ${nh} scripts added`);
  const chFile = P('data', 'characters.json'), chars = readJSON(chFile, []);
  for (const c of b.characters) { const k = chars.findIndex(x => x.id === c.id); if (k >= 0) chars[k] = c; else chars.push(c); }
  report.push(`saved characters: ${b.characters.length}`);
  let el = null; const elFile = P('config', 'elevenlabs.json');
  if (b.eleven) {
    el = readJSON(elFile, { model: 'eleven_v3', voices: [] }); el.voices ||= [];
    let nv = 0; for (const v of b.eleven.voices) if (!el.voices.some(x => x.id === v.id)) { el.voices.push(v); nv++; }
    const newKey = b.eleven.apiKey && b.eleven.apiKey !== el.apiKey; if (b.eleven.apiKey) el.apiKey = b.eleven.apiKey;
    report.push(`ElevenLabs: ${nv} voices added${newKey ? ', key updated to the one from the laptop' : ''}`);
  }
  if (dry) { console.log('DRY RUN (nothing written):\n- ' + report.join('\n- ')); return; }
  const bk = P('data', 'backups', 'before-import-' + new Date().toISOString().replace(/[:.]/g, '-')); fs.mkdirSync(bk, { recursive: true });
  for (const f of [dbFile, chFile, elFile]) if (fs.existsSync(f)) fs.copyFileSync(f, path.join(bk, path.basename(f)));
  // files: the imported videos' folders, character photos, brand kit, reference playbook
  let files = 0; const src = path.join(dir, 'files');
  for (const id of take) files += copyDir(path.join(src, 'jobs', id), P('jobs', id));
  files += copyDir(path.join(src, 'data'), P('data'));
  writeJSON(dbFile, db); writeJSON(chFile, chars); if (el) writeJSON(elFile, el);
  console.log(`imported (backup: ${rel(bk)}):\n- ` + report.join('\n- ') + `\n- files copied: ${files}`);
}

const [cmd, a, b2] = process.argv.slice(2);
try {
  if (cmd === 'export' && a && b2) doExport(a, path.resolve(b2));
  else if (cmd === 'import' && a) await doImport(path.resolve(a), process.argv.includes('--dry-run'));
  else console.log('use: export <flowId> <folder>  |  import <folder> [--dry-run]');
} catch (e) { console.log('Not done: ' + e.message); process.exit(1); }
