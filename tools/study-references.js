// node tools/study-references.js <channel id>
// The owner's reference ads (Library items used for "Reference ad", lib/library.js) studied once, so plans learn from them:
// for each video, 6 frames on one sheet + what is said (speech recognition, any language), then Claude reads them all and
// writes the channel's ad playbook: hooks, structure, pace, look, sound, captions, calls to action. Saved as
// data/references/<channel>.json; plans for that channel get the playbook (lib/v2/histprompt.js REFERENCE ADS).
import '../lib/env.js';   // config/.env first: the studio's Claude sign-in and keys
import fs from 'fs'; import path from 'path';
import { ROOT, settings } from '../lib/store.js';
import { run } from '../lib/pipeline.js';
import { list, fileOf } from '../lib/library.js';
import { askClaude, extractJSON } from '../lib/claude.js';

const channel = process.argv[2]; if (!channel) { console.error('usage: node tools/study-references.js <channel id>'); process.exit(1); }
const out = path.join(ROOT, 'data', 'references'), work = path.join(out, channel); fs.mkdirSync(work, { recursive: true });
const refs = list().filter(x => x.tag === 'reference' && (x.channel === channel || x.channel === 'all'));
if (!refs.length) { console.error('no reference ads for this channel in the Library'); process.exit(1); }
const PY = path.join(settings().libraryPath, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const seen = [];
for (const [i, x] of refs.entries()) {
  const src = fileOf(x), sheet = path.join(work, x.id + '.jpg'), said = path.join(work, x.id + '.txt'), dur = x.dur || 30;
  if (!fs.existsSync(sheet)) {   // 6 frames across the video, 3 x 2
    const fps = (6 / Math.max(1, dur)).toFixed(4);
    try { await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-vf', `fps=${fps},scale=320:-2,tile=3x2`, '-frames:v', '1', sheet]); } catch (e) { console.log('frames failed', x.name, e.message); }
  }
  if (!fs.existsSync(said)) {
    try { const t = await run(PY, [path.join(ROOT, 'tools', 'transcribe.py'), src], { env: { HS_ASR_MODEL: 'small', HS_ASR_LANG: 'auto', PYTHONIOENCODING: 'utf-8' } }); fs.writeFileSync(said, String(t).trim()); }
    catch (e) { fs.writeFileSync(said, ''); console.log('speech failed', x.name, e.message.slice(0, 120)); }
  }
  seen.push({ id: x.id, name: x.name, dur: Math.round(dur), sheet: path.basename(sheet), said: fs.readFileSync(said, 'utf8').slice(0, 1500) });
  console.log(`${i + 1}/${refs.length} ${x.name}`);
}
const prompt = `You are the creative strategist of the brand's video ads. The owner gave these ${seen.length} reference ads (their own past ads and examples they like). For each one there is a picture of 6 frames across the video (left to right, top to bottom) in this folder, and what is said in it.
Read EVERY frame picture with the Read tool, then study them as a set.

${seen.map((s, k) => `${k + 1}. "${s.name}" (${s.dur} s) frames: ${s.sheet}\n   said: ${s.said || '(no speech found: music only, or text on screen)'}`).join('\n')}

Write what makes these ads work, so new ads for this brand follow the same playbook without copying any of them:
Return ONLY JSON:
{"playbook": "markdown, at most 450 words: HOOKS (the kinds that open these ads, with 3 short examples in their language), STRUCTURE (the beats and their seconds), WHO IS ON SCREEN (people, settings, how the product appears), LOOK (colours, text on screen, captions, graphics, motion), SOUND (music, voice, effects), CALLS TO ACTION, and 5 rules to follow",
 "videos": [{"name": "...", "hook": "the first 2 seconds in one line", "format": "e.g. shopkeeper skit, talking head, screen demo, emotional story", "why": "one line: what works"}]}`;
console.log('Claude is studying the references');
const reply = await askClaude(prompt, { cwd: work, timeoutMs: 40 * 60 * 1000, extraArgs: ['--allowedTools', 'Read'], label: 'study reference ads' });
const res = extractJSON(reply);
fs.writeFileSync(path.join(out, channel + '.json'), JSON.stringify({ at: Date.now(), count: seen.length, ...res }, null, 1));
fs.writeFileSync(path.join(out, channel + '.md'), String(res.playbook || ''));
console.log('playbook written:', path.join(out, channel + '.md'));
