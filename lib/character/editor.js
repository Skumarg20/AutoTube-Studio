// Claude as the video editor of a character video. After the voices are made, Claude reads the script and decides, for
// each on-camera line, where a graphic B-roll card cuts away from the speaker (the voice goes on) and where a small
// graphic chip pops beside them. The engine draws both (engine/lib/edit.js); the cuts between shots are planned in
// clips.js (planCuts). The decisions are kept in the job folder (edit.json), so a re-render costs nothing.
import fs from 'fs'; import path from 'path'; import crypto from 'crypto';
import { askClaude, extractJSON } from '../claude.js';
import { CAMERA } from './prompts.js';
import { TRANSITIONS } from '../../engine/lib/edit.js';
import { CUT_MENU } from './clips.js';
import { rule } from '../rules.js';

export const BROLL_KINDS = ['stat', 'icon', 'list', 'compare'];
export const GFX_KINDS = ['chip', 'counter'];
export const EDIT_ICONS = ['bill', 'chat', 'seen', 'clock', 'calendar', 'rupee', 'check', 'cross', 'alert', 'bell', 'phone', 'chart-up', 'chart-down', 'send', 'shop', 'user', 'cash', 'lock', 'mail', 'star'];
const MIN_BROLL_WORDS = () => rule('minBrollWords');   // Studio rules
const said = (say, w) => !!w && String(say).toLowerCase().includes(String(w).toLowerCase());
const short = (t, n = 28) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = v => { const x = +String(v ?? '').replace(/[^\d.]/g, ''); return Number.isFinite(x) ? x : 0; };

// keep only what the engine can draw, tied to words of this line
export function normalizeEdit(l) {
  if (l.cutIn != null && l.cutIn !== 'cut' && !TRANSITIONS[l.cutIn]) delete l.cutIn;     // the owner's transition into this line
  if (l.autoCut != null && !TRANSITIONS[l.autoCut]) delete l.autoCut;                    // Claude's
  if (l.camera !== CAMERA.on) { delete l.broll; delete l.gfx; return; }
  const words = String(l.say).split(/\s+/).length, b = l.broll;
  if (b && typeof b === 'object' && BROLL_KINDS.includes(b.kind) && words >= MIN_BROLL_WORDS() && rule('brollShare') > 0) {
    const o = { kind: b.kind };
    if (said(l.say, b.at)) o.at = String(b.at); if (said(l.say, b.until)) o.until = String(b.until);
    if (b.icon && EDIT_ICONS.includes(b.icon)) o.icon = b.icon;
    if (b.kind === 'stat') Object.assign(o, { value: num(b.value), prefix: short(b.prefix, 4), suffix: short(b.suffix, 8), label: short(b.label) });
    if (b.kind === 'icon') Object.assign(o, { icon: o.icon || 'star', label: short(b.label), sub: short(b.sub, 40) });
    if (b.kind === 'list') o.items = (Array.isArray(b.items) ? b.items : []).map(it => Array.isArray(it) ? [short(it[0]), it[1] === 'cross' ? 'cross' : 'check'] : [short(it), 'check']).filter(it => it[0]).slice(0, 3);
    if (b.kind === 'compare') Object.assign(o, { a: [short((b.a || [])[0], 16), num((b.a || [])[1])], b: [short((b.b || [])[0], 16), num((b.b || [])[1])], prefix: short(b.prefix, 4), suffix: short(b.suffix, 8), good: b.good === 'a' ? 'a' : 'b' });
    const ok = { stat: o.value > 0, icon: !!o.label, list: (o.items || []).length >= 2, compare: o.a && (o.a[1] || o.b[1]) }[b.kind];
    if (ok) l.broll = o; else delete l.broll;
  } else delete l.broll;
  const g = (Array.isArray(l.gfx) ? l.gfx : []).filter(e => e && GFX_KINDS.includes(e.k)).map(e => {
    const o = { k: e.k, ...(said(l.say, e.at) ? { at: String(e.at) } : {}), ...(EDIT_ICONS.includes(e.icon) ? { icon: e.icon } : {}) };
    return e.k === 'chip' ? { ...o, text: short(e.text, 22) } : { ...o, value: num(e.value), prefix: short(e.prefix, 4), suffix: short(e.suffix, 8), label: short(e.label, 16) };
  }).filter(e => e.k === 'chip' ? e.text : e.value > 0).slice(0, 2);
  if (g.length) l.gfx = g; else delete l.gfx;
}

function editPrompt(plan) {
  const cast = new Map((plan.cast || []).map(m => [m.id, m.name]));
  const lines = plan.chapters.flatMap((c, i) => c.lines.map(l => `${l.id} | scene ${i + 1} (${c.place || 'app screens'}) | ${l.camera === CAMERA.on ? 'ON CAMERA' : 'voice over app screens'} | ${cast.get(l.speaker) || 'narrator'}: "${l.say}"`));
  return `You are the video editor of a short character video (realistic actors speaking on camera, and screens of the real app in between).
The clips are already shot. The cuts between shots are already chosen. Your job: graphics that help the viewer, only on ON CAMERA lines.

For an ON CAMERA line you may add:
1. "broll": a graphic B-roll card that cuts AWAY from the speaker for 1.2-2.5 seconds while their voice continues (like an editor laying a cut-away over a talking head). It starts on the word "at" and covers up to the word "until". Kinds:
   {"kind":"stat","value":21,"prefix":"","suffix":" DIN","label":"2-4 words","icon":optional icon} a number that counts up
   {"kind":"icon","icon":icon,"label":"1-3 words","sub":"optional 2-6 words"} one big icon
   {"kind":"list","items":[["2-3 words","check"|"cross"],...]} 2-3 points that tick in
   {"kind":"compare","a":["label",value],"b":["label",value],"prefix":"","suffix":"","good":"b"} two bars, before/after
2. "gfx": 0-1 small chip that pops beside the speaker on a word, the face stays on screen:
   {"k":"chip","icon":icon,"text":"1-3 words","at":"word"} or {"k":"counter","value":45000,"prefix":"₹","suffix":"","label":"1-2 words","at":"word"}
Icons: ${EDIT_ICONS.join(', ')}.
3. "cut": the transition INTO this line's picture, when the picture changes from the line before (every ON CAMERA line after the first, and the first voice-over line after an ON CAMERA line). Transitions:
${Object.entries(TRANSITIONS).map(([k, v]) => `   ${k}: ${v.look}`).join('\n')}
   Fitting choices by the kind of change:
   next speaker in the same place: ${[...new Set(CUT_MENU.same)].join(', ')} (the switch from one person to the other must be clearly seen; never punch or a plain cut here)
   a new place: ${CUT_MENU.place.join(', ')} · the same place later in time: ${CUT_MENU.later.join(', ')}
   person -> app screens: ${CUT_MENU.toScreen.join(', ')} · app screens -> person: ${CUT_MENU.fromScreen.join(', ')}
   A sad, worried or relieved moment may take dissolve. Vary them: do not use the same transition twice in a row.

RULES:
- A graphic shows what is being SAID at that moment: a number, money, a time, a thing (bill, reminder, payment), a yes/no. No decoration.
- Never cut away on the first line's opening words, on a strong emotion or reaction, or on the call to action: the face matters there (a chip is fine).
- B-roll only on lines of ${MIN_BROLL_WORDS()}+ words, on at most ${Math.round(rule('brollShare') * 100)}% of the ON CAMERA lines; chips on at most half of them. Fewer, better graphics beat many.
- Words on graphics: 1-4 words, in the video's own language as spoken (Hinglish in Roman letters). Numbers as digits.
- Never draw the product's app, its screens, buttons or logo, nor any brand's logo (the real app has its own screens).
- "at" and "until" are words that appear in that line's text.

THE SCRIPT:
${lines.join('\n')}

Return ONLY JSON: {"lines": {"<line id>": {"broll": {...} or null, "gfx": [...], "cut": "transition name" or null}}} with an entry for each ON CAMERA line and for each voice-over line that follows an ON CAMERA line.`;
}

export async function planEdit({ plan, dir, log, model }) {
  const all = plan.chapters.flatMap(c => c.lines), on = all.filter(l => l.camera === CAMERA.on); if (!on.length) return 0;
  const key = crypto.createHash('sha1').update(JSON.stringify(['v3', all.map(l => [l.id, l.say, l.camera])])).digest('hex').slice(0, 16), file = path.join(dir, 'edit.json');
  let saved = null; try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { }
  if (!saved || saved.key !== key) {
    try {
      const reply = await askClaude(editPrompt(plan), { model, cwd: dir, timeoutMs: 10 * 60 * 1000, log, label: 'video editor (graphics, transitions)' });
      saved = { key, lines: (extractJSON(reply) || {}).lines || {} }; fs.writeFileSync(file, JSON.stringify(saved, null, 1));
    } catch (e) { log('editor: no graphics this time (' + String(e.message).slice(0, 120) + ')'); return 0; }
  }
  let n = 0;
  for (const l of all) {
    const d = saved.lines[l.id] || {}; l.autoCut = d.cut || undefined;
    if (l.camera === CAMERA.on) { l.broll = d.broll || undefined; l.gfx = d.gfx || undefined; }
    normalizeEdit(l); n += (l.broll ? 1 : 0) + (l.gfx ? l.gfx.length : 0);
  }
  log(`editor: ${on.filter(l => l.broll).length} B-roll cards, ${on.reduce((a, l) => a + (l.gfx || []).length, 0)} chips on ${on.length} on-camera lines; transitions: ${all.filter(l => l.autoCut).map(l => l.id + ' ' + l.autoCut).join(', ') || 'by the rules'}`);
  return n;
}
