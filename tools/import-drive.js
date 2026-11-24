// node tools/import-drive.js <folder> [channel id]
// Puts every file of a content-drive folder (Logos, Screens, Graphics & Elements, BG Sound, Sound Effects, Videos) into the
// Library (lib/library.js), with its type, what it is used for and a description (from the folder's brand.json when it
// has one, else from the file name). Files are hard-linked, not copied. Running it again only adds new files.
import '../lib/env.js';   // config/.env first: the studio's Claude sign-in and keys
import fs from 'fs'; import path from 'path';
import { ROOT } from '../lib/store.js';
import { addLocal } from '../lib/library.js';

const dir = path.resolve(ROOT, process.argv[2] || 'data/margbooks-drive'), channel = process.argv[3] || 'all';
let known = {}; try { known = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(dir, 'brand.json'), 'utf8')).map(x => [x.file, x])); } catch { }
const nice = f => path.basename(f, path.extname(f)).replace(/(-?\d{5,}|-Photoroom|_\d{4}-\d\d.*$|copy|png download|icon png|vidssave\.com|From Klickpin\.com-?)/gi, ' ').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
// folder -> [kind, tag, what it is]
function classify(rel) {
  const top = rel.split('/')[0], ext = path.extname(rel).toLowerCase(), media = /\.(mp4|mov|webm|m4v)$/.test(ext), img = /\.(png|jpe?g|webp|gif|svg)$/.test(ext), aud = /\.(mp3|wav|m4a|aac|ogg)$/.test(ext);
  if (top === 'Logos') return img ? ['logo', null, 'Logo'] : ['video', 'logo-anim', 'Logo animation'];
  if (top === 'Screens') return ['screen', null, 'App screen'];
  if (top === 'BG Sound') return [media || aud ? 'audio' : 'other', 'music', 'Background music'];
  if (top === 'Sound Effects') return ['audio', 'sfx', 'Sound effects pack'];
  if (top === 'Videos') return ['video', 'reference', 'Reference ad video'];
  if (top === 'Graphics & Elements') return img ? ['icon', null, '3D icon / graphic'] : ['video', 'motion', /BG Animation/.test(rel) ? 'Motion background' : 'Motion graphic'];
  return img ? ['graphic', null, 'Graphic'] : media ? ['video', null, 'Video'] : aud ? ['audio', null, 'Audio'] : ['other', null, 'File'];
}
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
let added = 0, skipped = 0;
for (const abs of walk(dir)) {
  const rel = path.relative(dir, abs).split(path.sep).join('/');
  if (/^(brand|index)\.json$/.test(rel) || rel.endsWith('.part')) continue;
  const [kind, tag, what] = classify(rel), k = known[rel];
  const desc = k ? `${k.desc}` : `${what}: ${nice(rel)}`;
  const item = addLocal(abs, { name: path.basename(rel), kind, tag, desc, channel, source: 'drive:' + rel });
  if (item) { added++; console.log('added', kind, tag || '', rel); } else skipped++;
}
console.log(`done: ${added} added, ${skipped} already in the library`);
