// The content library: everything the owner uploads once and the videos use again — logos, app screenshots, icons,
// graphics, photos, audio, video clips. Files live in data/library/, the list in data/library.json:
//   { id, file, kind, name, desc, channel ('all' or a channel id), bytes, dur?, addedAt }
// Pictures (logo, screen, icon, graphic, photo) of a channel are offered to that channel's plans next to its brand kit
// (lib/brand.js); a logo can be put on a video (plan.logo). The channels' brand kits from the content drive are listed
// with the library, read-only.
import fs from 'fs'; import path from 'path'; import crypto from 'crypto'; import { execFileSync } from 'child_process';
import { ROOT } from './store.js';
import { rule } from './rules.js';

export const LIB_DIR = path.join(ROOT, 'data', 'library');
const INDEX = path.join(ROOT, 'data', 'library.json');
export const KINDS = { logo: 'Logo', screen: 'App screenshot', icon: 'Icon', graphic: 'Graphic', photo: 'Photo', audio: 'Audio / music', video: 'Video clip', other: 'Other' };
export const PICTURE_KINDS = ['logo', 'screen', 'icon', 'graphic', 'photo'];
// what an item is used for, beyond its kind: background music, a sound-effects pack, a reference ad, a motion background
export const TAGS = { music: 'Background music', sfx: 'Sound effects', reference: 'Reference ad (for planning)', motion: 'Motion background / element', 'logo-anim': 'Logo animation' };
const EXT = { image: /^\.(png|jpe?g|webp|gif|svg)$/, audio: /^\.(mp3|wav|m4a|aac|ogg)$/, video: /^\.(mp4|mov|webm|m4v)$/ };

const read = () => { try { return JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { return []; } };
const write = list => { fs.mkdirSync(path.dirname(INDEX), { recursive: true }); fs.writeFileSync(INDEX, JSON.stringify(list, null, 1)); };
export const list = () => read();
export const get = id => read().find(x => x.id === id) || null;
export const fileOf = x => path.join(LIB_DIR, x.file);

// the kind an upload most likely is, from its file type (the owner can change it)
function guessKind(ext, kind) {
  if (KINDS[kind]) return kind;
  return EXT.audio.test(ext) ? 'audio' : EXT.video.test(ext) ? 'video' : EXT.image.test(ext) ? 'graphic' : 'other';
}

// a streamed upload (the request body is the file)
export async function addFromRequest(req, { name = 'file', kind, desc = '', channel = 'all' } = {}) {
  const ext = path.extname(name).toLowerCase();
  if (!EXT.image.test(ext) && !EXT.audio.test(ext) && !EXT.video.test(ext) && !/^\.(pdf|json|txt)$/.test(ext)) throw new Error('use a picture (png, jpg, webp, svg), audio (mp3, wav, m4a) or video (mp4, mov, webm)');
  const id = 'L' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'), file = id + ext;
  fs.mkdirSync(LIB_DIR, { recursive: true });
  const ws = fs.createWriteStream(path.join(LIB_DIR, file)); req.pipe(ws);
  await new Promise((ok, bad) => { ws.on('finish', ok); ws.on('error', bad); req.on('error', bad); });
  const k = guessKind(ext, kind), bytes = fs.statSync(path.join(LIB_DIR, file)).size;
  let dur; if (k === 'audio' || k === 'video') { try { dur = +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(LIB_DIR, file)]).toString().trim() || undefined; } catch { } }
  const item = { id, file, kind: k, name: String(name).slice(0, 120), desc: String(desc || '').slice(0, 400), channel: channel || 'all', bytes, ...(dur ? { dur: +dur.toFixed(1) } : {}), addedAt: Date.now() };
  const all = read(); all.unshift(item); write(all); return item;
}

// a file already on this computer (an import from the content drive): hard-linked into the library when it can be (no
// second copy on disk), else copied. "source" marks where it came from, so an import never adds the same file twice.
export function addLocal(abs, { name, kind, desc = '', channel = 'all', source, tag } = {}) {
  const all = read(); if (source && all.some(x => x.source === source)) return null;
  const ext = path.extname(abs).toLowerCase(), id = 'L' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'), file = id + ext, dest = path.join(LIB_DIR, file);
  fs.mkdirSync(LIB_DIR, { recursive: true }); try { fs.linkSync(abs, dest); } catch { fs.copyFileSync(abs, dest); }
  const k = guessKind(ext, kind), bytes = fs.statSync(dest).size;
  let dur; if (k === 'audio' || k === 'video') { try { dur = +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', dest]).toString().trim() || undefined; } catch { } }
  const item = { id, file, kind: k, name: String(name || path.basename(abs)).slice(0, 120), desc: String(desc).slice(0, 400), channel, bytes, ...(dur ? { dur: +dur.toFixed(1) } : {}), ...(tag ? { tag } : {}), ...(source ? { source } : {}), addedAt: Date.now() };
  all.push(item); write(all); return item;
}

// the background music for a video: the plan's own choice ("library:<id>", "generated", "none"), else (Rules > Background
// music = Library) a track of the video's channel, the same one every time the video is made
export function musicFor({ choice = 'auto', flowId = null, seed = '' } = {}) {
  if (choice === 'generated' || choice === 'none') return null;
  const ok = x => x && x.kind === 'audio' || x && x.kind === 'video' && x.tag === 'music';
  if (String(choice).startsWith('library:')) { const x = get(choice.slice(8)); return ok(x) && fs.existsSync(fileOf(x)) ? x : null; }
  if (rule('musicSource') !== 'library') return null;
  const list = read().filter(x => ok(x) && (x.tag || 'music') === 'music' && (x.channel === 'all' || x.channel === flowId) && fs.existsSync(fileOf(x)));
  if (!list.length) return null;
  const h = [...String(seed)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7); return list[h % list.length];
}

export function update(id, fields = {}) {
  const all = read(), x = all.find(i => i.id === id); if (!x) throw new Error('no such item');
  if (fields.kind && KINDS[fields.kind]) x.kind = fields.kind;
  if (typeof fields.desc === 'string') x.desc = fields.desc.slice(0, 400);
  if (typeof fields.name === 'string' && fields.name.trim()) x.name = fields.name.trim().slice(0, 120);
  if (typeof fields.channel === 'string') x.channel = fields.channel || 'all';
  if (typeof fields.tag === 'string') { if (TAGS[fields.tag]) x.tag = fields.tag; else delete x.tag; }
  write(all); return x;
}

export function remove(id) {
  const all = read(), x = all.find(i => i.id === id); if (!x) return false;
  try { fs.unlinkSync(fileOf(x)); } catch { }
  write(all.filter(i => i.id !== id)); return true;
}

// a channel's pictures for its plans, shaped like brand-kit items (lib/brand.js)
export function picturesFor(flowId) {
  return read().filter(x => PICTURE_KINDS.includes(x.kind) && (x.channel === 'all' || x.channel === flowId) && fs.existsSync(fileOf(x)))
    .map(x => ({ file: x.name, abs: fileOf(x), desc: x.desc || x.name, role: x.kind === 'photo' || x.kind === 'graphic' ? 'image' : x.kind, library: x.id, source: x.source }));
}
