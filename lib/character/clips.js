// Character pipeline, per video: the first frame of every line a character is seen saying (for the storyboard), then one
// Omni Flash clip per character line. A clip's sound is that line's voice; its picture plays full screen when the line is
// "on" camera, and is not used when the line is "off" (the voice is heard over the line's screens, nobody is shown).
// Narrator lines are not made here: lib/v2/voice.js speaks them with the channel's narrator voice.
// Continuity: a scene's frames are made in order, each with the previous one as a reference, so the place and the people's
// positions carry over. Pace: the silence Omni leaves at both ends of a clip is cut, so lines follow each other tightly.
// Everything comes from the job itself (plan.cast and the approved photos in jobs/<id>/char/cast/), so any render
// worker can make the clips.
import fs from 'fs'; import path from 'path';
import { ROOT, settings } from '../store.js';
import { run } from '../pipeline.js';
import { generateImage, generateVideo, geminiWaits } from '../gemini.js';
import { castOf, castRefs } from './cast.js';
import { keyframePrompt, clipPrompt, clipSeconds, onScreenOf, NARRATOR, CAMERA } from './prompts.js';
import { TRANSITION_SECONDS } from '../../engine/lib/edit.js';
import { rule } from '../rules.js';
import { AsyncLocalStorage } from 'async_hooks';
import * as JC from '../jobctx.js';
const lineCtx = new AsyncLocalStorage();   // which line a Gemini call is for (to count refusals per clip)

const CLIP_DIR = 'char';                                   // jobs/<id>/char/<line id>.png | .mp4 | .cut.mp4
const keyframeOf = (jobDir, lineId) => path.join(jobDir, CLIP_DIR, lineId + '.png');
const clipOf = (jobDir, lineId) => path.join(jobDir, CLIP_DIR, lineId + '.mp4');
const cutOf = (jobDir, lineId) => path.join(jobDir, CLIP_DIR, lineId + '.cut.mp4');
const isCharacterLine = l => l.id && l.speaker && l.speaker !== NARRATOR;
export const characterLines = plan => plan.chapters.flatMap(c => c.lines).filter(isCharacterLine);
// the scenes with their character lines; "seen" = the lines a character is seen saying
const scenesOf = plan => plan.chapters.map(scene => ({ scene, lines: scene.lines.filter(isCharacterLine) }));

// runs fn over items, at most `limit` at a time, keeping the order of results. One failure does not stop the others:
// every item is tried and each one that succeeds is cached, then the first error is thrown (the next try of the render
// only has to make what is still missing). After a Google billing refusal, a used-up budget or a hold, no NEW item is
// started (they would only be refused too); the ones already running finish, then the error is thrown.
const STOP_ALL = /eligible paid billing|Gemini budget/i;
async function inParallel(items, limit, fn) {
  const out = new Array(items.length); let next = 0, first = null, stop = false;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !stop) { const i = next++; try { out[i] = await fn(items[i], i); } catch (e) { first = first || e; if (e.cancelled || STOP_ALL.test(String(e.message))) stop = true; } }
  }));
  if (first) throw first;
  return out;
}

// one scene's frames, in order: each new frame also sees the previous one (same place, same positions)
async function sceneKeyframes(job, plan, dir, scene, lines) {
  const cast = castOf(plan), made = []; let previous = null;
  for (const line of lines.filter(l => l.camera === CAMERA.on)) {
    const refs = [...castRefs(dir, onScreenOf(line, cast)), ...(previous ? [previous] : [])];
    made.push(await generateImage({ prompt: keyframePrompt(line, cast, scene), refs, size: '1K', take: takeOf(line, 'frame'), jobId: job.id, out: keyframeOf(dir, line.id) }));
    previous = keyframeOf(dir, line.id);
  }
  return made;
}

// storyboard stage (after the owner approved the cast). Unchanged frames come from the cache, so editing a plan only pays
// for the frames that changed. Scenes run side by side; the frames inside a scene one after the other.
export async function makeKeyframes(job, log) {
  const dir = path.join(ROOT, 'jobs', job.id), res = (await inParallel(scenesOf(job.script), 3, ({ scene, lines }) => sceneKeyframes(job, job.script, dir, scene, lines))).flat();
  const paid = res.filter(r => !r.cached);
  log(`cast: ${res.length} storyboard frames${paid.length ? ` (${paid.length} new, $${paid.reduce((a, r) => a + r.usd, 0).toFixed(2)})` : ', all unchanged'}`);
}

// where the speech starts and ends in a clip (ffmpeg silencedetect), to cut the silence Omni leaves around a line
async function speechSpan(file, dur) {
  const out = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=noise=-35dB:d=0.15', '-f', 'null', '-']);
  const starts = [...out.matchAll(/silence_start: ([\d.]+)/g)].map(m => +m[1]), ends = [...out.matchAll(/silence_end: ([\d.]+)/g)].map(m => +m[1]);
  const begin = starts.length && starts[0] < 0.05 && ends.length ? ends[0] : 0;
  const lastStart = starts.length ? starts[starts.length - 1] : null, finish = lastStart !== null && lastStart > begin && (ends.length < starts.length || ends[ends.length - 1] >= dur - 0.05) ? lastStart : dur;
  return { from: Math.max(0, begin - 0.08), to: Math.min(dur, finish + 0.15) };
}
// how much faster to play a line Omni spoke slowly: up to the target pace (settings characterWordsPerSecond, default 2.6),
// at most 1.15x so the voice still sounds natural; 1 = as made
const MAX_SPEED_UP = () => rule('maxClipSpeed');   // Studio rules
function paceSpeed(say, seconds, st) {
  const wps = String(say).split(/\s+/).filter(Boolean).length / Math.max(0.5, seconds), target = +st.characterWordsPerSecond || 2.6;
  return wps >= target ? 1 : +Math.min(MAX_SPEED_UP(), target / wps).toFixed(3);
}
const durationOf = async file => +(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])).trim();

// a line the owner asked to make again: line.retake = { frame: { n, note }, clip: { n, note } }. A new take number is a
// new request (the cache keeps the old one); the note goes into that prompt (lib/character/prompts.js)
const takeOf = (line, what) => (line.retake && line.retake[what] && line.retake[what].n) || 0;

// one character line's clip: Omni Flash makes it (or the cache gives it), then the silence at both ends is cut and a dragged
// line is played a little faster, picture and sound together so lip-sync holds, into <line id>.cut.mp4
async function makeLineClip({ job, plan, dir, line, scene = {}, st = settings() }) {
  const cast = castOf(plan), seen = line.camera === CAMERA.on, seconds = clipSeconds(line.say);
  const resolution = seen ? (st.characterResolution || '720p') : (st.characterVoiceOnlyResolution || '360p');   // a voice-only clip is never seen
  const images = [...(seen ? [keyframeOf(dir, line.id)] : []), ...castRefs(dir, seen ? onScreenOf(line, cast) : cast.filter(m => m.id === line.speaker))];
  const clip = await generateVideo({ prompt: clipPrompt(line, cast, { seconds, language: plan.language, scene }), images, seconds, resolution, take: takeOf(line, 'clip'), jobId: job.id, out: clipOf(dir, line.id) });
  const span = await speechSpan(clip.file, await durationOf(clip.file)), cut = cutOf(dir, line.id), trim = line.trim || {};
  span.from += trim.start || 0; span.to = Math.max(span.from + 0.5, span.to - (trim.end || 0));   // the editor's cut, on top
  const speed = line.speed || paceSpeed(line.say, span.to - span.from, st);   // the editor's speed, else a dragged line a little faster
  await run('ffmpeg', ['-y', '-loglevel', 'error', '-ss', span.from.toFixed(3), '-to', span.to.toFixed(3), '-i', clip.file,
    ...(speed !== 1 ? ['-filter:v', `setpts=PTS/${speed}`, '-filter:a', `atempo=${speed}`] : []), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', cut]);
  return { clip, cut, seen, seconds, resolution, speed };
}

// the owner's "make this again" on one line: its frame (a line seen on camera) or its clip. Only that one is paid for;
// a new frame also makes the line's clip new at the next render (the clip starts from the frame).
export async function remakeLine(job, lineId, what, log) {
  const plan = job.script, dir = path.join(ROOT, 'jobs', job.id), cast = castOf(plan);
  const scene = plan.chapters.find(c => c.lines.some(l => l.id === lineId)), line = scene && scene.lines.find(l => l.id === lineId);
  if (!line || !isCharacterLine(line)) throw new Error('only a character line has a frame and a clip');
  if (what === 'frame') {
    if (line.camera !== CAMERA.on) throw new Error('a voice-only line has no frame');
    const seenBefore = scene.lines.slice(0, scene.lines.indexOf(line)).filter(l => isCharacterLine(l) && l.camera === CAMERA.on).pop();
    const refs = [...castRefs(dir, onScreenOf(line, cast)), ...(seenBefore && fs.existsSync(keyframeOf(dir, seenBefore.id)) ? [keyframeOf(dir, seenBefore.id)] : [])];
    const r = await generateImage({ prompt: keyframePrompt(line, cast, scene), refs, size: '1K', take: takeOf(line, 'frame'), jobId: job.id, out: keyframeOf(dir, line.id) });
    log(`remake: new frame for ${line.id}${r.cached ? ' (from the cache)' : ` ($${r.usd.toFixed(2)})`}`);
    return r;
  }
  if (line.camera === CAMERA.on && !fs.existsSync(keyframeOf(dir, line.id))) throw new Error('this line has no frame yet: approve the cast first');
  const { clip, speed } = await makeLineClip({ job, plan, dir, line, scene });
  log(`remake: new clip for ${line.id}${speed !== 1 ? `, played ${speed}x` : ''}${clip.cached ? ' (from the cache)' : ` ($${clip.usd.toFixed(2)})`}`);
  return clip;
}

// render stage: speaks the character lines into <vdir>/<line id>.wav; returns { line id: seconds }
export async function speakCharacterLines({ job, plan, dir, vdir, log }) {
  const st = settings(), cast = castOf(plan), lines = characterLines(plan), dur = {};
  if (lines.some(l => !castRefs(dir, [cast.find(m => m.id === l.speaker)].filter(Boolean)).length)) throw new Error('a character in this video has no approved photo yet: approve the cast at the top of the plan first');
  const sceneOf = new Map(plan.chapters.flatMap(scene => scene.lines.map(l => [l.id, scene])));
  for (const { scene, lines: ls } of scenesOf(plan)) if (ls.some(l => l.camera === CAMERA.on && !fs.existsSync(keyframeOf(dir, l.id)))) await sceneKeyframes(job, plan, dir, scene, ls);
  log(`cast: ${lines.length} character lines with Omni Flash`);
  let made = 0;
  // the dashboard's clip grid (job.progress.items): one item per line, its state and how often Google refused it
  const nameOf = id => (cast.find(m => m.id === id) || {}).name || id;
  const items = Object.fromEntries(lines.map(l => [l.id, { label: `${l.id} · ${nameOf(l.speaker)}`, state: 'waiting', refused: 0, frame: l.camera === CAMERA.on }]));
  const send = (ids, extra = {}) => JC.progress({ stage: 'clips', total: lines.length, done: made, items: Object.fromEntries(ids.map(id => [id, items[id]])), ...extra });
  send(Object.keys(items));
  // Google's refusals are retried quietly in lib/gemini.js. Only this video's calls count (two videos can be made at
  // once in one worker); every 2 minutes the log says how many, so a long wait is visible there too
  const me = JC.current(), waits = { billing: 0, quota: 0 };
  const onWait = k => {
    if (JC.current() !== me) return;
    waits[k]++; const id = lineCtx.getStore(); if (id && items[id]) { items[id].refused++; items[id].state = 'trying'; }
    send(id && items[id] ? [id] : [], { waiting: { code: k === 'billing' ? 'GOOGLE_BILLING' : 'GOOGLE_QUOTA', at: Date.now() } });
  };
  geminiWaits.on('wait', onWait);
  const tick = setInterval(() => {
    if (!waits.billing && !waits.quota) return;
    log(`cast: ${made}/${lines.length} clips ready; still trying the rest (Google refused ${waits.billing} call(s) for billing${waits.quota ? `, ${waits.quota} for the per-minute limit` : ''} in the last 2 minutes; refused calls cost nothing)`);
    waits.billing = waits.quota = 0;
  }, 120e3);
  try { await inParallel(lines, 5, line => lineCtx.run(line.id, async () => {   // all clips of a Short at once (Omni Flash quota waits are in lib/gemini.js)
    items[line.id].state = 'trying'; send([line.id]);
    let made1;
    try { made1 = await makeLineClip({ job, plan, dir, line, scene: sceneOf.get(line.id) || {}, st }); }
    catch (e) { if (!e.cancelled) { items[line.id].state = 'failed'; items[line.id].error = String(e.message).slice(0, 300); send([line.id]); } throw e; }
    const { clip, cut, seen, seconds, resolution, speed } = made1;
    const wav = path.join(vdir, line.id + '.wav');
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', cut, '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', wav]);
    dur[line.id] = +((fs.statSync(wav).size - 44) / (24000 * 2)).toFixed(3);   // 16-bit mono PCM after a 44-byte header
    log(`cast: line ${++made}/${lines.length} (${line.id}, ${seen ? 'on camera' : 'voice only'}, ${dur[line.id].toFixed(1)} of ${seconds} s spoken${speed !== 1 ? `, played ${speed}x` : ''}, ${resolution}${clip.cached ? ', cached' : `, $${clip.usd.toFixed(2)}`})`);
    Object.assign(items[line.id], { state: 'ready', usd: clip.cached ? 0 : clip.usd, cached: !!clip.cached }); send([line.id], { lastAt: Date.now() });
  }));
  } finally { clearInterval(tick); geminiWaits.off('wait', onWait); }
  return dur;
}

// ---------- editing between shots of a character video (the engine draws it: engine/lib/mix.js + edit.js) ----------
// Every cut gets a transition (engine/lib/edit.js TRANSITIONS). Who decides, first match wins:
//   1. the owner, in the dashboard editor (line.cutIn)
//   2. Claude's editor (line.autoCut, lib/character/editor.js), if it fits the kind of cut
//   3. the rules below, taking turns through each kind's menu so the same move doesn't repeat
// The kind of cut (what changes) sets the menu:
// Two clips in the same place are two shots from the same camera, which reads as a jump cut. So, as an editor would:
//   same place, next speaker -> J-cut (the new voice starts a moment before its picture) + the shot size changes
//                               (wide <-> closer on the speaker) + whip / zoom bounce / pan around / blur / light wipe (always visible)
//   a new place              -> whip / pan around / light wipe, towards the new speaker's side
//   the same place, later    -> light-leak flash / blink / fade to black / dissolve
//   person -> app screens    -> zoom-through / light wipe / blur
//   app screens -> person    -> whip / pan around / zoom bounce / blink
//   a sad, worried or relieved line after a change of place or time -> dissolve
//   the very first clip      -> plain cut
// Between two shots the previous picture holds until the next one is in, so no frame is ever empty.
const EDIT = { jcut: 0.12, closeTwoShot: 1.22, closeSingle: 1.12, adjacent: 0.5, screenGap: 1.2 };
const TRANSITION = new Proxy(TRANSITION_SECONDS, { get: (o, k) => o[k] == null ? o[k] : o[k] * rule('transitionSpeed') });   // seconds of each transition (engine/lib/edit.js) × the owner's transition length
export const CUT_MENU = {
  same: ['whip', 'zoombounce', 'pan', 'blur', 'lightwipe'],   // one person to the other: a move you can SEE (punch is too quiet here; the owner can still pick it)
  place: ['whip', 'pan', 'lightwipe'],
  later: ['flash', 'blink', 'fade', 'dissolve'],
  toScreen: ['zoom', 'lightwipe', 'blur'],
  fromScreen: ['whip', 'pan', 'zoombounce', 'blink'],
};
const SOFT = new Set(['sad', 'worried', 'relieved']), WHOOSH = new Set(['whip', 'pan', 'zoom', 'lightwipe', 'zoombounce']);   // the moves that get a whoosh
const TIME_WORDS = /\b(morning|afternoon|evening|night|noon|dawn|dusk|later|next day|tube ?light|sunlight|daylight)\b/gi;
const placeOf = scene => String(scene.place || '').toLowerCase().replace(/\s+/g, ' ').trim();
const placeKey = scene => placeOf(scene).replace(TIME_WORDS, '').replace(/[^a-z]+/g, ' ').trim();
// where the speaker stands, from the scene's blocking ("Raju behind the counter on the right; Sunil ... on the left")
function speakerX(scene, name) {
  const part = String(scene.blocking || '').split(/[;.]/).find(p => p.toLowerCase().includes(String(name).toLowerCase())) || '';
  return /\bright\b/i.test(part) ? 0.66 : /\bleft\b/i.test(part) ? 0.34 : 0.5;
}
function planCuts(clips, plan, shots) {
  const cast = castOf(plan), lineOf = new Map(plan.chapters.flatMap((c, ch) => c.lines.map(l => [l.id, { l, ch, scene: c }])));
  const screens = shots.filter(s => s.type === 'scene'), sfx = [], turn = {};
  // the transition for a cut of this kind into line l: the owner's, then Claude's (if it fits this kind), then the menu's next
  const pick = (kind, l) => {
    if (l.cutIn && (l.cutIn === 'cut' || TRANSITION[l.cutIn] != null)) return l.cutIn;
    if (l.autoCut && CUT_MENU[kind].concat(kind === 'same' ? [] : ['dissolve']).includes(l.autoCut)) return l.autoCut;
    if (kind !== 'same' && kind !== 'toScreen' && SOFT.has(l.emotion)) return 'dissolve';
    const m = CUT_MENU[kind], k = turn[kind] = (turn[kind] ?? -1) + 1; return m[k % m.length];
  };
  clips.forEach((c, k) => {
    const { l, ch, scene } = lineOf.get(c.line), prev = clips[k - 1], next = clips[k + 1], speaker = cast.find(m => m.id === l.speaker) || {};
    c.ch = ch; c.x = speakerX(scene, speaker.name || ''); c.way = c.x < .5 ? -1 : 1;   // a whip arrives from the speaker's side
    const screenBefore = screens.filter(s => s.t < c.t0 && (!prev || s.t > prev.t0)).pop();
    const adjacent = prev && !screenBefore && c.t0 - prev.t1 < EDIT.adjacent && c.voiceIndex === prev.voiceIndex + 1;
    if (adjacent) {
      const ps = lineOf.get(prev.line).scene, same = prev.ch === ch || placeOf(ps) === placeOf(scene), later = !same && placeKey(ps) === placeKey(scene);
      c.from = 'clip';
      if (same) { c.cut = pick('same', l); c.show = +(c.t0 + rule('jcut')).toFixed(3); c.size = prev.size === 'wide' ? 'close' : 'wide'; }
      else { c.cut = pick(later ? 'later' : 'place', l); c.show = c.t0; c.size = 'wide'; }
      prev.hold = c.show;   // the previous picture stays until this one is in
    } else if (screenBefore) { c.from = 'screen'; c.cut = pick('fromScreen', l); c.show = +(c.t0 - .12).toFixed(3); c.size = 'wide'; }
    else { c.cut = 'cut'; c.show = c.t0; c.size = 'wide'; }
    c.zoom = c.size === 'close' ? ((l.withWho || []).length ? rule('closeZoom') : +(1 + (rule('closeZoom') - 1) * .55).toFixed(3)) : 1;
    if (WHOOSH.has(c.cut) && rule('transitionWhoosh')) sfx.push({ t: +(c.show + TRANSITION[c.cut] * .45).toFixed(3), k: 'whoosh', keep: true });
    // the app screens that follow this clip: zoom through into them; the clip holds until they start
    const after = screens.find(s => s.t >= c.t0 + .5 && (!next || s.t < next.t0));
    if (after && after.t - c.t1 < EDIT.screenGap) {
      const kind = pick('toScreen', lineOf.get(after.line)?.l || {}); c.hold = after.t;
      if (TRANSITION[kind]) { c.out = { t: after.t, kind }; if (WHOOSH.has(kind) && rule('transitionWhoosh')) sfx.push({ t: +(after.t + TRANSITION[kind] * .4).toFixed(3), k: 'whoosh', keep: true }); }
    }
  });
  clips.forEach(c => delete c.voiceIndex);   // only needed to tell which clips follow each other
  return sfx;
}

// after the timeline: cut each on-camera clip into frames at the video's frame rate and tell the page where it plays,
// when to punch in (the line's "punch" word, timed by the captions) and how it is cut from the clip before it
export async function addClipsToTimeline({ TL, mix, plan, dir, fps, width }) {
  const seen = new Map(characterLines(plan).filter(l => l.camera === CAMERA.on).map(l => [l.id, l])), norm = w => String(w).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  TL.characters = [];
  for (const [voiceIndex, v] of mix.voice.entries()) {
    const line = seen.get(v.id); if (!line) continue;
    const rel = `img/${CLIP_DIR}/${v.id}`, out = path.join(dir, rel);
    fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', cutOf(dir, v.id), '-vf', `fps=${fps},scale=${width}:-2`, '-q:v', '3', path.join(out, 'f%05d.jpg')]);
    const frames = fs.readdirSync(out).length, word = line.punch && norm(line.punch);
    const hit = word && TL.phrases.flatMap(p => p.w).find(w => w.line === v.id && norm(w.w).includes(word));
    TL.characters.push({ line: v.id, t0: v.at, t1: +(v.at + frames / fps).toFixed(3), dir: rel, frames, fps, voiceIndex, ...(hit ? { punch: hit.s } : {}) });
  }
  mix.sfx = [...(mix.sfx || []), ...planCuts(TL.characters, plan, TL.shots)];
  TL.characterEdit = { speed: rule('transitionSpeed'), colors: { accent: rule('accentColor'), card: rule('cardColor'), ink: rule('inkColor') } };   // Studio rules for the engine
}
