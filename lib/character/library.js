// The character library: every character the owner approved in a character video, kept to be cast again. A saved
// character brings its approved photo (the reference that keeps the face the same in every frame and clip), its look,
// voice and usual place. Files: data/characters.json + data/characters/<id>.png.
//   saveFromJob(job, m)  - on "Looks right": add the character (or note that it was used again)
//   promptText(ids)      - the saved characters a new plan must use (lib/character/prompts.js)
//   attachSaved(job)     - a plan's cast member that is a saved character gets its photo; unchanged, it is approved
// Gemini voices are described in words, so a saved character sounds alike from video to video, not identical.
import fs from 'fs'; import path from 'path'; import crypto from 'crypto'; import { execFileSync } from 'child_process';
import { ROOT } from '../store.js';
import { castPhoto, castKey } from './cast.js';

const FILE = path.join(ROOT, 'data', 'characters.json'), DIR = path.join(ROOT, 'data', 'characters');
const FIELDS = ['name', 'role', 'look', 'voice', 'setting'];
// what makes a character the same person: the role changes with each story, the face, clothes, voice and place do not
const FACE = ['name', 'look', 'voice', 'setting'];
const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; } };
const write = l => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(l, null, 1)); };
export const list = () => read();
export const get = id => read().find(c => c.id === id) || null;
export const photoOf = c => path.join(DIR, c.photo);
const same = (a, b) => FACE.every(k => String(a[k] || '').trim() === String(b[k] || '').trim());

export function saveFromJob(job, m) {
  const src = castPhoto(path.join(ROOT, 'jobs', job.id), m.id); if (!fs.existsSync(src)) return null;
  const all = read(), key = castKey(m);
  let c = (m.savedId && all.find(x => x.id === m.savedId && same(x, m))) || all.find(x => x.key === key || same(x, m));
  if (!c) {
    c = { id: 'ch_' + crypto.randomBytes(4).toString('hex'), ...Object.fromEntries(FIELDS.map(k => [k, m[k] || ''])), key, channel: job.flowId || 'all', usedIn: [], fav: false, notes: '', createdAt: Date.now() };
    c.photo = c.id + '.png'; fs.mkdirSync(DIR, { recursive: true }); fs.copyFileSync(src, photoOf(c)); all.push(c);
  }
  if (!c.usedIn.includes(job.id)) c.usedIn.push(job.id);
  c.updatedAt = Date.now(); write(all); m.savedId = c.id; return c;
}

// a character from the owner's own photo (Library > Characters, or a plan's Cast panel): the photo is turned into a PNG
// and becomes the face reference, like an approved one
export function addFromPhoto(src, f = {}) {
  const name = String(f.name || '').trim().slice(0, 40); if (!name) throw new Error('Give the character a name.');
  const c = { id: 'ch_' + crypto.randomBytes(4).toString('hex'), ...Object.fromEntries(FIELDS.map(k => [k, String(f[k] || '').trim().slice(0, 400)])), name, channel: f.channel || 'all', usedIn: [], fav: false, notes: '', uploaded: true, createdAt: Date.now() };
  if (!c.look) c.look = 'as in the photo';
  if (!c.voice) c.voice = 'natural, warm voice that fits the person in the photo';
  c.key = castKey(c); c.photo = c.id + '.png'; fs.mkdirSync(DIR, { recursive: true });
  try { execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', src, '-frames:v', '1', photoOf(c)], { windowsHide: true }); }
  catch { throw new Error('This file could not be read as a photo. Use a jpg, png or webp.'); }
  const all = read(); all.push(c); c.updatedAt = Date.now(); write(all); return c;
}

export function update(id, f = {}) {
  const all = read(), c = all.find(x => x.id === id); if (!c) throw new Error('no such character');
  if (typeof f.notes === 'string') c.notes = f.notes.slice(0, 400);
  if (typeof f.fav === 'boolean') c.fav = f.fav;
  if (typeof f.name === 'string' && f.name.trim()) c.name = f.name.trim().slice(0, 40);
  if (typeof f.channel === 'string') c.channel = f.channel || 'all';
  c.updatedAt = Date.now(); write(all); return c;
}
export function remove(id) { const all = read(), c = all.find(x => x.id === id); if (!c) return false; try { fs.unlinkSync(photoOf(c)); } catch { } write(all.filter(x => x.id !== id)); return true; }

// for the plan prompt: the saved characters this video must use
export function promptText(ids = []) {
  const cs = read().filter(c => ids.includes(c.id)); if (!cs.length) return '';
  return `SAVED CHARACTERS: the owner chose these recurring characters for this video. Put each one in "cast" with exactly this name, look, voice and setting, and its "savedId". Give them the roles they fit in the story; design a new character only for a role none of them can play.
${cs.map(c => JSON.stringify({ savedId: c.id, name: c.name, role: c.role, look: c.look, voice: c.voice, setting: c.setting })).join('\n')}`;
}

// a cast member that is a saved character: its photo goes into the job; if nothing about it changed it is approved
// already, else the saved photo is the face reference for its new photo (cast.js)
export function attachSaved(job) {
  const out = []; const all = read();
  for (const m of (job.script && job.script.cast) || []) {
    const c = m.savedId && all.find(x => x.id === m.savedId); if (!c) { delete m.savedId; continue; }
    const dst = castPhoto(path.join(ROOT, 'jobs', job.id), m.id);
    if (same(c, m)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true }); if (fs.existsSync(photoOf(c))) fs.copyFileSync(photoOf(c), dst);
      job.castOk = { ...job.castOk, [m.id]: castKey(m) }; out.push(m.name);
    }
  }
  return out;
}

// the photo a saved character's new look starts from (same face, other clothes or place)
export const faceRef = m => { const c = m.savedId && get(m.savedId); return c && fs.existsSync(photoOf(c)) ? photoOf(c) : null; };

// put a saved character in place of a cast member (the owner's "Use a saved character instead")
export function useSaved(job, castId, savedId) {
  const m = ((job.script && job.script.cast) || []).find(x => x.id === castId), c = get(savedId); if (!m || !c) throw new Error('no such character');
  const oldName = m.name; Object.assign(m, Object.fromEntries(FACE.map(k => [k, c[k]])), { savedId: c.id });   // the plan keeps its role for this story
  if (oldName && oldName !== c.name) {   // the dialogue calls the character by its new name
    const re = new RegExp(`\\b${oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
    for (const ch of job.script.chapters) for (const l of ch.lines) { l.say = l.say.replace(re, c.name); if (l.caption) l.caption = l.caption.replace(re, c.name); if (l.tts) l.tts = l.tts.replace(re, c.name); }
  }
  return m;
}
