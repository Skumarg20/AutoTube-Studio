// How a script is written (owner, 2026-11-23, from research on retention, performance ads and dialogue):
//   1. the blueprint and writing rules the planner follows (scriptRules), including 3 hooks of different kinds
//   2. the script doctor: a second Claude reads the finished plan against a checklist, scores it, picks the strongest hook
//      and rewrites only the weak lines (scriptDoctor). The scorecard is shown with the plan, for the owner.
// Only Claude is used here: no Gemini cost.
import { askClaude, extractJSON } from '../claude.js';

export const HOOK_TYPES = {
  problem: 'the pain, said by the person who has it, with a concrete number or detail',
  claim: 'a bold, specific and TRUE claim or result',
  question: 'a question the viewer has asked themselves',
  contrast: 'before / after, or "everyone does X, but..."',
  secret: 'an open loop: something hidden that only the end reveals',
};

// the blueprint + writing rules added to the plan prompt
export function scriptRules({ long = false, ad = false, character = false } = {}) {
  const beats = long
    ? `BLUEPRINT (long video):
- 0-10 s HOOK + PROMISE: the strongest claim or question, then what the viewer will get by the end.
- Plant 2-3 OPEN LOOPS (questions or promises) early; close each one later, and open the next in the same breath.
- Every 30-90 s something changes: a new chapter, a turn in the story, a new kind of picture.
- Around two thirds in, a RE-HOOK ("but the strangest part is still coming...").
- END: pay off the first promise; the call to action is one clear step.`
    : ad
      ? `BLUEPRINT (Short ad, 40-55 s):
- 0-2 s HOOK: ${character ? 'a character ON CAMERA' : 'a person or their situation'} with the specific pain or result, and its 1-3 key words on screen ("₹45,000, teen hafte se 'kal'").
- 2-10 s PROBLEM + AGITATE: make the loss concrete (money, days, embarrassment, a lost customer), not general.
- 10-35 s SOLUTION: the product comes in only after the problem is clear; one feature per beat, each shown on its real screen, with proof (a number, a step).
- 35-55 s PAYOFF + ONE CALL TO ACTION: answer the hook's question; one action only, and what the viewer gets from it.`
      : `BLUEPRINT (Short, 40-55 s):
- 0-2 s HOOK: the most surprising true point, with its key words on screen.
- Then every line raises the next question; one idea only.
- END: the payoff, and a last line that loops back to the first or asks a question for the comments.`;
  return `${beats}
WRITING RULES:
- SPECIFIC beats general: amounts, days, names, places ("₹45,000", "teen hafte", "Sharma ji"), never "bahut paisa" or "many problems".
- ONE video = one idea and ONE call to action.
- Every line earns its place: cut a line that only repeats what the picture already shows or what was already said.
- Written to be SAID: short sentences, natural spoken rhythm; read every line aloud in your head.${character ? `
- DIALOGUE: people talk the way they really talk: they interrupt, answer a question with a question, leave things half said, and show feelings through what they do and dodge, not by naming them (subtext). No explaining to each other what both already know. Names only when someone is called. Vary short and long lines.` : ''}
- No "best", "#1", "guaranteed" or other absolute claims; no invented numbers, reviews or offers.
HOOKS: write 3 different hooks of different kinds, from: ${Object.entries(HOOK_TYPES).map(([k, v]) => `${k} (${v})`).join('; ')}. Put them in "hooks": [{"type": "...", "say": "..."}], each a complete first line in the video's language that fits the rest of the script. Line 1 of the script is the strongest of them.`;
}

// keep the planner's / doctor's hooks valid
export function normalizeHooks(p) {
  p.hooks = (Array.isArray(p.hooks) ? p.hooks : []).filter(h => h && String(h.say || '').trim()).map(h => ({ type: HOOK_TYPES[h.type] || h.type === 'original' ? h.type : 'claim', say: String(h.say).replace(/\s+/g, ' ').trim() })).slice(0, 3);
  if (!p.hooks.length) delete p.hooks;
}

export const DOCTOR_CHECKS = {
  hook: 'Hook: lands in under 3 seconds, specific, makes you need the next line',
  face: 'A person (or their situation) in the first 2 seconds',
  order: 'Problem made concrete BEFORE the product or the answer',
  specific: 'Specific numbers, names, places instead of general words',
  every_line: 'Every line earns its place (no repeats, no filler)',
  spoken: 'Sounds natural said aloud, in the video\'s language',
  dialogue: 'Dialogue is real: subtext, no explaining (character videos)',
  payoff: 'The hook is paid off; the end loops or asks a question',
  cta: 'One clear call to action with what the viewer gets',
  truth: 'Every claim is true and backed (knowledge base, sources)',
};

// a second Claude edits the script: scores, best hook, rewrites of weak lines. Returns { plan, card } or null.
export async function scriptDoctor({ plan, format, brief, kb = '', character = false, log = () => { }, model }) {
  const all = plan.chapters.flatMap(c => c.lines), cast = new Map((plan.cast || []).map(m => [m.id, m.name]));
  if (!all.length) return null;
  const checks = Object.entries(DOCTOR_CHECKS).filter(([k]) => character || k !== 'dialogue');
  const prompt = `You are the script editor of a ${format === 'long' ? 'long YouTube video' : 'YouTube Short / Reel'}${character ? ' with realistic AI actors' : ''}. Make this script stronger WITHOUT changing what it is about.
TITLE: ${plan.title}
${brief && brief.prompt ? `BRIEF: ${String(brief.prompt).slice(0, 1500)}\n` : ''}${kb ? `PRODUCT FACTS (the only allowed source for product claims):\n${String(kb).slice(0, 6000)}\n` : ''}
THE SCRIPT (line id | who | ${character ? 'on camera or voice-over | ' : ''}what is said):
${all.map(l => `${l.id} | ${cast.get(l.speaker) || 'narrator'}${character ? ` | ${l.camera === 'on' ? 'ON CAMERA' : 'voice-over'}` : ''} | ${l.say}`).join('\n')}
HOOK OPTIONS the writer gave: ${(plan.hooks || []).map((h, i) => `[${i}] (${h.type}) ${h.say}`).join(' · ') || 'none'}

1. Score the script 1-5 on each check (5 = excellent):
${checks.map(([k, v]) => `- ${k}: ${v}`).join('\n')}
2. Pick the strongest first line: the index of a hook option, or null to keep line 1.
3. Rewrite ONLY lines that score low on a check (at most a third of the lines). Keep each line's speaker, meaning, facts and language; keep it about the same length or shorter${character ? '; an ON CAMERA line stays at most 11 words' : ''}; keep every number true. Do not touch lines that are already good.
4. Give the 2-3 most useful notes for the owner, one short sentence each, in simple English.

Return ONLY JSON: {"scores": {"<check>": 1-5}, "hook": index or null, "rewrites": {"<line id>": "new text"}, "notes": ["..."]}`;
  let r; try { r = extractJSON(await askClaude(prompt, { model, timeoutMs: 10 * 60 * 1000, log, label: 'script doctor' })); } catch (e) { log('script doctor: skipped (' + String(e.message).slice(0, 100) + ')'); return null; }
  const out = structuredClone(plan), lines = new Map(out.chapters.flatMap(c => c.lines).map(l => [l.id, l])), changed = [];
  // a new text keeps the line's voice direction tag ("[curious] ...") for the voice
  const setSay = (l, say) => { const tag = (String(l.tts || '').match(/^\s*(\[[^\]]{2,30}\])/) || [])[1]; l.say = say; if (l.tts) l.tts = (tag ? tag + ' ' : '') + say; changed.push(l.id); };
  const first = out.chapters[0].lines[0], h = Number.isInteger(r.hook) && out.hooks && out.hooks[r.hook];
  if (h && h.say !== first.say) { out.hooks[r.hook] = { type: 'original', say: first.say }; setSay(first, h.say); }
  const cap = Math.max(1, Math.ceil(all.length / 3));
  for (const [id, say] of Object.entries(r.rewrites || {}).slice(0, cap)) { const l = lines.get(id); if (l && typeof say === 'string' && say.trim() && say.trim() !== l.say) setSay(l, say.replace(/\s+/g, ' ').trim()); }
  const scores = Object.fromEntries(checks.map(([k]) => [k, Math.max(1, Math.min(5, Math.round(+((r.scores || {})[k]) || 3)))]));
  const total = Math.round(Object.values(scores).reduce((a, b) => a + b, 0) / (checks.length * 5) * 100);
  out.scriptCard = { scores, total, notes: (Array.isArray(r.notes) ? r.notes : []).map(String).slice(0, 3), rewritten: changed, hookSwapped: !!h };
  log(`script doctor: score ${total}/100; ${changed.length ? `rewrote ${changed.join(', ')}` : 'no line needed a rewrite'}${h ? ' (new hook)' : ''}`);
  return { plan: out, card: out.scriptCard };
}

// ---------- STEP 1 of a video from an approved title: the words only ----------
// The owner reads and edits the script (dashboard: Script ready), and the plan (themes, scenes, cast looks, shots) is
// made afterwards from exactly those words (lib/v2/histprompt.js FIXED SCRIPT). Owner, 2026-11-23.
// Text format the owner edits: one spoken line per row; in a character video each row is "Speaker: words"
// ("Narrator: ..." for the voice-over).
export const NARRATOR_NAME = 'Narrator';
export function scriptDraftPrompt({ format, title, brief = null, channel, info = {}, langRule = '', kbRules = '', kb = '', references = '', characterVideo = false, savedCast = '', research = false, notes = '', previous = '', minutes = 8, maxCast = 3, maxOnWords = 11, maxLineWords = 18, words }) {
  const long = format === 'long';
  return `${research ? 'RESEARCH FIRST: before writing anything, use WebSearch and WebFetch to research this title properly (several searches; read reliable pages, start with the sources in the brief). Verify every fact, date, number and claim you will use; prefer what you verified over memory.\n\n' : ''}You write the SCRIPT, only the words that are said out loud, for one ${long ? `long YouTube video of about ${minutes} minutes` : 'YouTube Short / Instagram Reel (under 60 seconds)'} on the channel "${channel}"${info.niche ? ` (about: ${info.niche})` : ''}${info.audience ? `, for ${info.audience}` : ''}.
The video's TITLE is fixed: ${title}${brief && brief.prompt ? `\nThe creator's brief (follow it closely): ${brief.prompt}` : ''}
The owner reads and edits this script before anything else is made; the scenes, themes and pictures are planned later from your words. So write the best possible words and nothing else.
${kb ? `\n${kbRules}\n"""\n${kb}\n"""\n` : ''}${references ? `\nREFERENCE ADS (the playbook learned from the owner's own past ads: follow it for hooks and structure; never copy one ad):\n"""\n${references}\n"""\n` : ''}
${langRule}

${scriptRules({ long, ad: characterVideo || !!kb, character: characterVideo })}

LENGTH: about ${words} spoken words in all.
${characterVideo ? `CHARACTER VIDEO: realistic AI actors say lines on camera, a narrator may say the rest. Use 1-${maxCast} characters with short first names. Every line belongs to ONE speaker: a character's name, or "${NARRATOR_NAME}".
- The first line (the hook) and the call to action are said by a character.
- Lines a character says to the camera are SHORT (3-${maxOnWords} words: the hook, a reaction, a punchline, the call to action). A longer thought is split into lines of at most ${maxLineWords} words.
- Natural, conversational dialogue; people talk to each other, not in slogans.${savedCast ? `\n${savedCast}\n(Use these saved characters by their names.)` : ''}` : `One narrator says every line ("speaker": "${NARRATOR_NAME}"). Lines are at most ${maxLineWords + 8} words.`}
Write only words that are spoken: no scene directions, no [brackets], no emojis, no stage notes.
${previous ? `\nTHE PREVIOUS DRAFT:\n"""\n${previous}\n"""` : ''}${notes ? `\nTHE OWNER'S NOTES FOR THIS VERSION (most important): ${notes}` : ''}

Return ONLY this JSON:
{"title": "${title.replace(/"/g, "'")}", "angle": "one sentence: the idea of this script", "hooks": [{"type": "problem|claim|question|contrast|secret", "say": "a complete first line"}, two more of other kinds], ${characterVideo ? '"cast": [{"name": "Raju", "role": "who they are in the story"}], ' : ''}"lines": [{"speaker": "${characterVideo ? `a cast name or ${NARRATOR_NAME}` : NARRATOR_NAME}", "say": "..."}], "sources": ["the URLs you used"]}`;
}
// the editable text from Claude's JSON draft
// a speaker name that survives the "Speaker: words" text (parseDraft): no ':' or line breaks, at most 30 characters
const speakerName = s => String(s || '').replace(/[:\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30).trim() || NARRATOR_NAME;
export function draftFromReply(raw, character) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  const lines = (Array.isArray(raw.lines) ? raw.lines : []).filter(l => l && typeof l === 'object' && !Array.isArray(l)).map(l => ({ speaker: speakerName(l.speaker), say: String(l.say ?? '').replace(/\s+/g, ' ').trim() })).filter(l => l.say);
  if (!lines.length) throw new Error('Claude returned a script without lines');
  const hooks = (Array.isArray(raw.hooks) ? raw.hooks : []).filter(h => h && String(h.say || '').trim()).slice(0, 3).map(h => ({ type: HOOK_TYPES[h.type] ? h.type : 'claim', say: String(h.say).trim() }));
  const text = lines.map(l => character ? `${l.speaker}: ${l.say}` : l.say).join('\n');
  return { text, hooks, angle: String(raw.angle || '').slice(0, 300), cast: character && Array.isArray(raw.cast) ? raw.cast.filter(c => c && c.name).slice(0, 4).map(c => ({ name: speakerName(c.name), role: String(c.role || '').trim() })) : [], sources: (Array.isArray(raw.sources) ? raw.sources : []).filter(u => typeof u === 'string' && /^https?:\/\//.test(u)).slice(0, 12) };
}
// the owner's (edited) text back into lines; counts for the dashboard and the length check
export function parseDraft(text, character, wordsPerMinute = 150) {
  const lines = String(text || '').split(/\r?\n/).map(r => r.trim()).filter(Boolean).map(r => {
    const m = character && /^([^:]{1,30}):\s*(.+)$/.exec(r);
    return m ? { speaker: m[1].trim(), say: m[2].trim() } : { speaker: NARRATOR_NAME, say: r };
  });
  const words = lines.reduce((a, l) => a + l.say.split(/\s+/).filter(Boolean).length, 0), wpm = +wordsPerMinute > 0 ? +wordsPerMinute : 150;
  return { lines, words, seconds: Math.round(words / (wpm / 60)), speakers: [...new Set(lines.map(l => l.speaker))] };
}
