// Data for the Manual edit screen (dashboard): every spoken line of a finished video with where it plays, its words and
// their timing, its edits so far, and a film strip (frames of the finished video while the line plays). Frames are made
// once per finished video into jobs/<id>/out/strips/ and made again when the video changes.
import fs from 'fs'; import path from 'path'; import { execFile } from 'child_process';
import { ROOT } from './store.js';

const exec = (cmd, args) => new Promise((ok, bad) => execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (e, out) => e ? bad(e) : ok(out)));
const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
// words spread over the spoken part of a line, by length (character clips have no word timings)
function spread(text, from, to) {
  const ws = String(text || '').split(/\s+/).filter(Boolean), w = ws.map(x => x.length + 2), tot = w.reduce((a, b) => a + b, 0) || 1; let t = from;
  return ws.map((x, k) => { const s = t; t += (to - from) * w[k] / tot; return { w: x, s: +s.toFixed(3), e: +t.toFixed(3) }; });
}

export async function editorData(job) {
  const dir = path.join(ROOT, 'jobs', job.id), video = job.files && job.files.video ? path.join(ROOT, job.files.video) : path.join(dir, 'final.mp4');
  const pace = (job.files && job.files.pace) || {}, plines = new Map((pace.lines || []).map(l => [l.id, l]));
  if (!fs.existsSync(video) || !plines.size || !job.script) return null;
  const words = readJSON(path.join(dir, 'voices', 'words.json')) || {}, dur = readJSON(path.join(dir, 'voices', 'dur.json')) || {};
  const out = path.join(dir, 'out', 'strips'), stamp = Math.round(fs.statSync(video).mtimeMs), cache = path.join(out, 'frames.json');
  let frames = readJSON(cache); if (!frames || frames.stamp !== stamp) { fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true }); frames = { stamp, lines: {} }; }
  const cast = new Map((job.script.cast || []).map(m => [m.id, m.name])), character = job.pipeline === 'character';
  const all = job.script.chapters.flatMap((ch, ci) => ch.lines.map(l => ({ l, ci, ch })));
  const res = [];
  for (const [k, { l, ci, ch }] of all.entries()) {
    const p = plines.get(l.id); if (!p) continue;
    const d = +(dur[l.id] || p.seconds || 0); if (!d) continue;
    // the film strip: one frame every ~0.6 s, 2 to 8 frames
    if (!frames.lines[l.id]) {
      const n = Math.max(2, Math.min(8, Math.round(d / 0.6))), pat = path.join(out, `${l.id}_%02d.jpg`);
      try { await exec('ffmpeg', ['-v', 'error', '-y', '-ss', Math.max(0, p.at).toFixed(2), '-t', d.toFixed(2), '-i', video, '-vf', `fps=${(n / d).toFixed(4)},scale=-2:120`, '-frames:v', String(n), '-q:v', '5', pat]); } catch { }
      frames.lines[l.id] = fs.readdirSync(out).filter(f => f.startsWith(l.id + '_')).sort().map(f => `/jobs/${job.id}/out/strips/${f}?${stamp}`);
    }
    const said = Array.isArray(words[l.id]) && words[l.id].length ? words[l.id].map(([w, s, e]) => ({ w, s: +s, e: +e })) : null;
    const prev = all[k - 1] && all[k - 1].l, on = l.camera === 'on';
    res.push({
      id: l.id, n: k + 1, scene: ci + 1, place: ch.place || ch.style || '', who: cast.get(l.speaker) || 'Narrator', kind: on ? 'person' : 'screen',
      at: p.at, dur: d, lead: p.lead || 0, tail: p.tail || 0,
      words: said || spread(l.caption || l.say, Math.min(d * .3, p.lead || .15), Math.max(d * .7, d - (p.tail || .15))), approx: !said,
      say: l.say, caption: l.caption || '', trim: l.trim || null, speed: l.speed || 1, gap: l.gap ?? 0.08, cutIn: l.cutIn || '', autoCut: l.autoCut || '',
      transition: character && k > 0 && (on || (prev && prev.camera === 'on')), frames: frames.lines[l.id] || [],
    });
  }
  fs.writeFileSync(cache, JSON.stringify(frames));
  return { video: `/${path.relative(ROOT, video).split(path.sep).join('/')}?${stamp}`, dur: pace.seconds || 0, format: job.format, lines: res };
}
