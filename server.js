// AutoTube Studio: local dashboard + automation.  Start: node server.js   then open http://localhost:4747
import './lib/env.js';   // config/.env first (keys, tunnel, port)
import http from 'http'; import fs from 'fs'; import path from 'path'; import { spawn, execFileSync } from 'child_process';
import { ROOT, settings, saveSettings, db, save, job, newId, today } from './lib/store.js';
import { askClaude, extractJSON, scriptPrompt, topicsPrompt, anglesPrompt } from './lib/claude.js';
import { buildVideo, validateScript } from './lib/pipeline.js';
import { listStyles, styleOf } from './lib/styles.js';
import { planPrompt, normalizePlan, PACKS, STYLES as V2ALL, MY_STYLES } from './lib/v2/plan.js';
const V2STYLES = Object.fromEntries(Object.entries(V2ALL).filter(([k]) => MY_STYLES.includes(k)));
import { buildVideoV2 } from './lib/v2/build.js';
import { examPlanPrompt } from './lib/v2/exam.js';
import { histPlanPrompt } from './lib/v2/histprompt.js';
import * as FL from './lib/flows.js';
import * as CN from './lib/connect.js';
import * as EL from './lib/eleven.js';
import * as WK from './lib/workers.js';
import * as ID from './lib/ideas.js';
import * as SA from './lib/scriptagent.js';
import * as US from './lib/users.js';
import * as BP from './lib/basepath.js';
import * as MAIL from './lib/mail.js';
import * as OP from './lib/ops.js';
import * as AN from './lib/appname.js';
import * as TN from './lib/tunnel.js';
import * as CA from './lib/claudeauth.js';
import * as KB from './lib/kb.js';
import { scriptDoctor, scriptDraftPrompt, draftFromReply, parseDraft } from './lib/v2/scriptcraft.js';
import { LANGS } from './lib/v2/histprompt.js';
import * as BR from './lib/brand.js';
import * as LIB from './lib/library.js';
import * as COSTS from './lib/costs.js';
import * as RULES from './lib/rules.js';
import * as CL from './lib/character/library.js';
import { editorData } from './lib/strips.js';
import { PIPELINE, pipelineOf, castOf, castKey, castApproved, dropStaleApprovals, makeCastPhotos } from './lib/character/cast.js';
import { makeKeyframes, remakeLine } from './lib/character/clips.js';
import { castChangePrompt, videoPrompts, CAMERA } from './lib/character/prompts.js';
import { geminiReady, GEMINI_SETUP, geminiKey } from './lib/gemini.js';
import { issueFor, PAUSED } from './lib/errors.js';
import * as HEALTH from './lib/health.js';
import { themeRules, themesFor, themeOf, CHARACTER_SHOT } from './lib/v2/themes.js';
import { FILM_RULES } from './lib/v2/director.js';
import { limitPause } from './lib/claude.js';
import { run as runCmd } from './lib/pipeline.js';
const isV2 = j => j.engine === 'v2';
// settings as the dashboard may see them: never the dashboard password data (remote: salt, hash, secret)
const publicSettings = s => { const { remote, ...rest } = s || {}; return rest; };
// what an editor can change in a finished video without making it from scratch (see lib/character/clips.js, lib/v2/voice.js)
const EDIT_TOOLS = `EDITING (this video is already made; prefer these small edits over rewriting):
- "trim": {"start": seconds, "end": seconds} on a line cuts that much (0-1.5) off the start or the end of what is seen and heard in that line.
- "speed" (0.85-1.3) plays a line slower or faster (picture and voice together); "gap" (0-1.5 s) is the pause after a line.
- "caption" on a line changes only the subtitle text (a typo, a shorter subtitle); top-level "captions": {"style": "word"|"phrase"|"off", "position": "low"|"middle"|"high", "size": "m"|"l"|"xl"} changes how subtitles look.
- A shot's "at" (a plain word of its line) sets when that shot starts; reorder, add or remove a line's shots to change what is on screen and when.
- A scene's "place"/"blocking" and a line's "action" change what a character clip shows; a line's "say", "emotion" or "pitch" changes what is said.
  Each of these makes that one line's clip again (it costs money), so change them only when a note asks for it; every other edit is free.`;
const LINE_EDIT_KEYS = ['trim', 'speed', 'gap', 'caption', 'cutIn'];   // what the owner may change on a line by hand (lib/v2/plan.js normalizeLineEdits)
const PLAN_META = ['userMedia', 'domain', 'look', 'avoidOpen', 'fast', 'pipeline', 'language', 'captions', 'rhythm', 'hooks', 'scriptCard'];
const keepPlanMeta = (from, to) => { for (const k of PLAN_META) if (from[k] !== undefined) to[k] = from[k]; return to; };
// plan problems Claude can fix by itself: theme rules and a Short that runs too long
const FIXABLE = e => e.startsWith('theme rules') || e.startsWith('character rhythm') || /^Short is about/.test(e);
// how the automatic plan fix repairs a character video's rhythm (lib/character/prompts.js RHYTHM)
const RHYTHM_FIX = 'When a rule says "character rhythm": split or shorten the on-camera ("on") lines and put styled lines ("camera": "off", the same voice, 1-2 shots in that chapter\'s theme that show what is said, no people) between them; keep the meaning and the facts.';
const LEN_FIX = 'Keep every line\'s "say" word for word, EXCEPT when a rule says the Short is too long: then shorten "say" by cutting filler words (never facts, numbers or names) until the Short is under 55 seconds, and keep every "at" word in its line.';
// themes the owner picked by hand on the plan page win over the theme mixing rules: those rules become warnings
function ownerWins(j, v) {
  if (!j.ownerThemes || !Object.keys(j.ownerThemes).length || !v || !v.errs) return v;
  const own = v.errs.filter(e => e.startsWith('theme rules')); v.errs = v.errs.filter(e => !own.includes(e)); v.warns = [...own.map(e => e + ' (kept: you chose these themes)'), ...(v.warns || [])]; return v;
}
const validate = j => isV2(j) ? ownerWins(j, normalizePlan(j.script, j.format)) : validateScript(j.script, j.format);

const PORT = +process.env.PORT || 4747;
const WORKER = !process.env.NO_WORKER;   // NO_WORKER=1: dashboard only (no scheduler, no rendering)
const SLOTS = [['long1', 'long'], ['long2', 'long'], ['short1', 'short'], ['short2', 'short'], ['short3', 'short'], ['short4', 'short']];
const activity = [];
// problems the owner must see on the dashboard (red box at the top) until they press Clear: failed videos, failed
// uploads, studio errors. Kept in memory; the job's own log keeps the full story.
const problems = [];
// services health (lib/health.js) plus what is configured: an unset key shows as "Not set", not as "idle"
function healthNow() {
  const k = geminiKey(), el = EL.info();
  return HEALTH.summary({ 'gemini-key': k ? { keyTail: '…' + k.slice(-4) } : { state: 'unset' }, elevenlabs: el.hasKey ? {} : { state: 'unset' }, 'gemini-video': geminiReady() ? {} : { state: 'unset' }, 'gemini-image': geminiReady() ? {} : { state: 'unset' } });
}
function problem(msg, jobId = null) { problems.unshift({ at: Date.now(), msg: String(msg).slice(0, 500), jobId }); problems.length = Math.min(problems.length, 30); }
function note(msg) { const line = `${new Date().toLocaleTimeString()}  ${msg}`; activity.unshift(line); activity.length = Math.min(activity.length, 200); console.log(line); if (/^(error \(kept running\)|crash|scheduler:)|\bfailed:/i.test(msg) && !/": (failed|upload_failed) - /.test(msg)) problem(msg); }
function jlog(j, msg) { j.log = j.log || []; j.log.push(`${new Date().toLocaleTimeString()} ${msg}`); if (j.log.length > 300) j.log.splice(0, j.log.length - 300); }
// what is already made for a character video, kept on disk while it waits (shown on the Paused card)
function savedSummary(j) {
  const d = path.join(ROOT, 'jobs', j.id, 'char'); let clips = 0, frames = 0;
  try { for (const f of fs.readdirSync(d)) { if (/^l\w+\.mp4$/.test(f) && !f.includes('.cut.')) clips++; else if (/^l\w+\.png$/.test(f)) frames++; } } catch { }
  return { clips, frames };
}
function setStatus(j, s, msg) { j.status = s; j.updatedAt = Date.now(); if (msg) jlog(j, msg); if (s === 'failed' && msg && !(j.issue && Date.now() - j.issue.at < 5000)) j.issue = issueFor(msg, j.issue); save(); note(`${j.slot || j.format} "${j.topic}": ${s}${msg ? ' - ' + msg : ''}`); if (['failed', 'upload_failed'].includes(s)) problem(`"${(j.script && j.script.title) || j.topic}": ${msg || s}`, j.id); if (s === 'script_review') prepareReview(j); }
// a storyboard of the plan as one image (tools/storyboard.py): every shot with its real screen or a general scene card,
// so anyone can check the video before it is made. Instant, no Claude call; redone whenever the plan changes.
async function prepareReview(j) {
  if (j.pipeline === PIPELINE.character && castOf(j.script).length) {
    const changed = dropStaleApprovals(j); if (changed.length) jlog(j, 'changed since approved: ' + changed.join(', ') + '. Approve the new photo.');
    if (!geminiReady()) jlog(j, 'cast photos not made: Gemini is not set up (' + GEMINI_SETUP + ')');
    else try {
      if (j.issue && j.issue.stage === 'cast') delete j.issue;
      const reused = CL.attachSaved(j); if (reused.length) jlog(j, `cast: saved character(s) ${reused.join(', ')}: photo and approval kept, no cost`);
      // an approval without a photo (an old page let it happen) is not an approval: frames need every face as their reference
      const noPhoto = castOf(j.script).filter(m => j.castOk && j.castOk[m.id] && !fs.existsSync(path.join(ROOT, 'jobs', j.id, 'char', 'cast', m.id + '.png')));
      if (noPhoto.length) { for (const m of noPhoto) delete j.castOk[m.id]; jlog(j, `cast: ${noPhoto.map(m => m.name).join(', ')} had no photo, so the approval is undone: make the photo, then approve it`); save(); }
      if (castApproved(j)) await makeKeyframes(j, m => jlog(j, m));
      else await makeCastPhotos(j, m => jlog(j, m), { only: j.castPhotoAsk || [], refOf: CL.faceRef });   // a new character: its prompt shows first; the photo is made when the owner asks
      j.castAt = Date.now(); save();
    } catch (e) { jlog(j, 'cast: ' + String(e.message).slice(0, 300)); j.issue = issueFor(e.message, j.issue, { stage: 'cast' }); save(); }
  }
  makeStoryboard(j);
}
function makeStoryboard(j) {
  try {
    if (!isV2(j) || !j.script || !Array.isArray(j.script.chapters)) return;
    const dir = path.join(ROOT, 'jobs', j.id); fs.mkdirSync(dir, { recursive: true });
    const used = new Set(j.script.chapters.flatMap(c => c.lines.flatMap(l => (l.shots || []).map(x => x.img))));
    const fl = j.flowId ? FL.getFlow(j.flowId) : null;
    // lines a character is seen saying show their storyboard frame (jobs/<id>/char/<line>.png) like an image
    const chapters = j.script.chapters.map(c => ({ ...c, lines: c.lines.map(l => ({ ...l, shots: (l.shots || []).map(x => x.type === CHARACTER_SHOT ? { ...x, img: 'char_' + l.id } : x) })) }));
    const frames = j.script.chapters.flatMap(c => c.lines).filter(l => l.camera === CAMERA.on).map(l => ({ id: 'char_' + l.id, file: `char/${l.id}.png`, label: (castOf(j.script).find(m => m.id === l.speaker) || {}).name || 'CHARACTER' }));
    fs.writeFileSync(path.join(dir, 'storyboard_plan.json'), JSON.stringify({ title: j.script.title, channel: fl ? fl.name : settings().channelName, chapters, media: [...(j.media || []).filter(m => used.has(m.id)), ...frames] }));
    const LIBP = settings().libraryPath, py = path.join(LIBP, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    runCmd(py, [path.join(ROOT, 'tools', 'storyboard.py'), dir, LIBP, ROOT], { env: { PYTHONIOENCODING: 'utf-8' } }).then(() => { j.storyboardAt = Date.now(); save(); }).catch(e => jlog(j, 'storyboard: ' + String(e.message).slice(0, 200)));
  } catch (e) { jlog(j, 'storyboard: ' + e.message); }
}

// ---------------- topics ----------------
function theme(name) { return db().themes.find(t => t.name === name); }
async function suggestTopics(name) {
  const th = theme(name); if (!th) throw new Error('unknown theme');
  const reply = await askClaude(topicsPrompt({ theme: name, channel: settings().channelName, existing: [...th.topics, ...db().usedTopics] }), { model: settings().claudeModel });
  const list = extractJSON(reply).map(x => x.topic || x).filter(Boolean);
  th.topics.push(...list.filter(t => !th.topics.includes(t))); save(); return list;
}
async function takeTopic(name) {
  const th = theme(name) || db().themes[0];
  if (!th.topics.length) await suggestTopics(th.name);
  const t = th.topics.shift(); db().usedTopics.push(t); save(); return t;
}

// ---------------- jobs ----------------
function pickStyle(format, th, wanted) {
  const T = theme(th) || {};
  let s = wanted || (format === 'long' ? T.longStyle : T.shortStyle) || 'archive-lighttable';
  if (format === 'long' && styleOf(s)?.mode === 'ai') s = (styleOf(T.longStyle)?.mode === 'fast' && T.longStyle) || 'archive-lighttable';
  return s;
}
// an approved title becomes a video: Claude researches it and writes the plan (a CSV row's own script is kept word for word)
function approveIdea(r, i, format, pipeline, castPick = []) {
  const fl = r.flowId ? FL.getFlow(r.flowId) : null;
  // scriptStep (step 1: the script only; the owner edits and approves it), fixedScript and fromIdea are set inside createJob, before the writer can start
  const j = createJob({ format, theme: fl ? fl.channel.niche : settings().activeTheme, topic: i.title, date: today(), flowId: fl ? fl.id : null, mode: 'brief', brief: { title: i.title, prompt: ID.briefFor(r, i) }, pipeline, castPick, scriptStep: true, fixedScript: i.script || null, fromIdea: { run: r.id, id: i.id, sources: i.sources } });
  i.status = 'approved'; i.jobId = j.id; i.format = format; save();
  return j;
}
function createJob({ format, theme: th, topic, slot = null, date = today(), angle = null, parent = null, style = null, special = false, specialStyle = null, flowId = null, publishAt = null, mode = 'auto', brief = null, draft = false, fromIdea = null, pipeline = PIPELINE.classic, castPick = [], scriptStep = false, fixedScript = null }) {
  const j = { id: newId(date, slot || format), date, slot, format, theme: th, topic, angle, parent, engine: settings().engine || 'v2', pack: (flowId && FL.getFlow(flowId) ? FL.getFlow(flowId).pack : (theme(th) || {}).pack) || 'auto', flowId, publishAt, mode, brief, media: [], channelName: flowId && FL.getFlow(flowId) ? FL.getFlow(flowId).channel.name : settings().channelName, voice: flowId && FL.getFlow(flowId) ? FL.getFlow(flowId).voice : undefined, style: pickStyle(format, th, style), status: 'writing', createdAt: Date.now(), log: [], uploads: {} };
  j.pipeline = pipelineOf(pipeline);
  if (j.pipeline === PIPELINE.character && Array.isArray(castPick) && castPick.length) j.castPick = castPick.filter(id => CL.get(id)).slice(0, 3);   // saved characters to cast (lib/character/library.js)
  if (draft) j.status = 'draft';
  if (fromIdea) j.fromIdea = fromIdea;   // set before the plan writer starts, so it researches the title on the web first
  if (scriptStep) j.scriptStep = true;
  if (fixedScript) j.fixedScript = fixedScript;
  db().jobs.push(j); save(); if (!draft) queueWrite(j.id); return j;
}
const writeQ = [], renderQ = [];
let writing = 0;   // plans being written right now (Claude runs several at once)
const writingNow = new Set();   // job ids being written right now: one job is never written twice at once
// pump runs on the next turn, so a caller can finish setting up the job (status, flags) before the writer reads it
function queueWrite(id) { if (!writeQ.includes(id)) writeQ.push(id); setImmediate(pump); }
function queueRender(id) { const j = job(id); if (j) { WK.queued(j); save(); } }   // a worker picks it up within a few seconds
// a worker finished a video: review it, or publish it on autopilot
function onRendered(j) {
  setStatus(j, 'video_review', 'video ready for review');
  const fl = j.flowId ? FL.getFlow(j.flowId) : null; if (fl && fl.approvals === 'none') { j.targets = { youtube: !!fl.upload.youtube, instagram: !!fl.upload.instagram && j.format === 'short', facebook: !!fl.upload.facebook }; setStatus(j, 'approved', `autopilot: will publish at ${j.publishAt || 'next check'}`); }
}

// step 1 of a video from a title: Claude researches it and writes the words only; the owner edits them (Script ready)
async function writeScriptDraft(j, args, fl, st) {
  const character = j.pipeline === PIPELINE.character, long = j.format === 'long';
  jlog(j, j.fromIdea ? 'Claude is researching the title on the web, then writing the script' : 'Claude is writing the script');
  const prompt = scriptDraftPrompt({ format: j.format, title: (j.brief && j.brief.title) || j.topic, brief: j.brief, channel: args.channel, info: args.info, langRule: LANGS[args.language] || LANGS.english,
    kbRules: KB.KB_RULES || '', kb: args.kb, references: args.references, characterVideo: character, savedCast: args.savedCast, research: !!j.fromIdea, notes: j.scriptNotes || '',
    previous: j.scriptNotes && j.scriptDraft ? j.scriptDraft.text : '', minutes: args.minutes, maxCast: RULES.rule('maxCast'), maxOnWords: RULES.rule('maxOnWords'), maxLineWords: 18,
    words: long ? Math.round((args.minutes || 8) * RULES.rule('wordsPerMinute')) : RULES.rule('shortWords') });
  const reply = await askClaude(prompt, { model: st.claudeModel, timeoutMs: 30 * 60 * 1000, extraArgs: j.fromIdea ? ID.WEB_TOOLS : [], label: 'script (research + words)' });
  const d = draftFromReply(extractJSON(reply), character);
  j.scriptDraft = { ...d, at: Date.now(), version: ((j.scriptDraft && j.scriptDraft.version) || 0) + 1 }; delete j.scriptNotes;
  const c = parseDraft(d.text, character, RULES.rule('wordsPerMinute'));
  setStatus(j, 'script_ready', `script ready: ${c.lines.length} lines, ${c.words} words, ~${c.seconds} s. Read it, change it if you like, then approve it to make the plan`);
}

async function pump() {
  if (!WORKER) return;
  while (writing < Math.max(1, +settings().writeSlots || 2) && writeQ.length) {
    const id = writeQ.shift(); if (writingNow.has(id)) continue;   // already being written: that write covers it
    writing++; writingNow.add(id); const j = job(id);
    (async () => {
      if (!j) return;
      try {
        setStatus(j, 'writing', 'Claude is writing the script');
        // shorts that spin off a long video use an angle taken from its script
        if (j.parent && !j.angle) {
          const p = job(j.parent);
          if (p?.script) { try { const scr = p.script.scenes ? p.script : { scenes: p.script.chapters.flatMap(c => c.lines.map(l => ({ narration: l.say }))) }; const angles = extractJSON(await askClaude(anglesPrompt({ topic: p.topic, script: scr }), { model: settings().claudeModel })); const sib = db().jobs.filter(x => x.parent === j.parent).indexOf(j); j.angle = angles[Math.max(0, sib) % angles.length]; } catch {} }
        }
        const st = settings();
        if (isV2(j)) {
          const fl = j.flowId ? FL.getFlow(j.flowId) : null;
          // a CSV row came with its own script: it is the draft, straight to the owner (no Claude call)
          if (j.scriptStep && !j.scriptApproved && j.fixedScript && !j.scriptDraft) { j.scriptDraft = { text: j.fixedScript, own: true, hooks: [], cast: [], sources: [], at: Date.now() }; delete j.fixedScript; const c = parseDraft(j.scriptDraft.text, j.pipeline === PIPELINE.character, RULES.rule('wordsPerMinute')); setStatus(j, 'script_ready', `${j.fromIdea && ID.findRun(j.fromIdea.run)?.agent ? 'the script agent\'s script' : j.fromIdea ? 'your script from the CSV' : 'your pasted script'}: ${c.lines.length} lines, ${c.words} words, ~${c.seconds} s. Read it, change it if you like, then approve it to make the plan`); return; }
          let narration = j.fixedScript || null;   // a script the owner wrote (CSV import) is said word for word
          if (j.mode === 'own' && j.voiceFile && j.voiceFirst) { jlog(j, 'transcribing your recording so the plan follows it'); const LIBP = settings().libraryPath; narration = (await runCmd(path.join(LIBP, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'), [path.join(ROOT, 'tools', 'transcribe.py'), path.join(ROOT, 'jobs', j.id, j.voiceFile)], { env: { PYTHONIOENCODING: 'utf-8' } })).trim(); }
          const exam = fl && fl.domain === 'exam';
          // exam channels: Hinglish/English/Hindi narration needs a voice that can speak it; the built-in English voices fall back to English
          const voice = j.voice || (fl && fl.voice) || st.voice, want = fl ? (fl.language || (exam ? 'hinglish' : 'english')) : 'english', lang = String(voice).startsWith('eleven:') ? want : 'english';
          if (fl && fl.language && fl.language !== 'english' && lang === 'english') jlog(j, `writing in English: ${fl.language} narration needs your ElevenLabs voice (the built-in voice "${voice}" only speaks English)`);
          const args = { format: j.format, theme: j.theme, topic: j.topic, channel: fl ? fl.channel.name : st.channelName, minutes: fl ? fl.longMinutes : st.longMinutes, angle: j.angle, pack: j.pack, info: fl ? fl.channel : {}, brief: j.brief, media: j.media || [], narration, language: lang, direct: String(voice).startsWith('eleven:'), look: 'board', recent: [...new Set(db().jobs.filter(x => x.flowId === j.flowId && x.id !== j.id && x.script && Array.isArray(x.script.chapters)).slice(-6).flatMap(x => x.script.chapters.map(c => c.style)))] };
          // the opening themes of the channel's last 3 plans: the next plan opens differently
          args.openers = [...new Set(db().jobs.filter(x => x.flowId === j.flowId && x.id !== j.id && x.script && Array.isArray(x.script.chapters) && x.script.chapters[0]).slice(-3).map(x => x.script.chapters[0].style))];   // THEMES.md: every plan is a Lemo Opuscar library-theme plan
          // company channels: the brand kit (logo, app screens, icons from the content drive) and product facts from the company KB
          if (fl) { try { args.references = fs.readFileSync(path.join(ROOT, 'data', 'references', fl.id + '.md'), 'utf8').slice(0, 6000); if (args.references) jlog(j, 'reference ads: the channel playbook goes into the plan'); } catch { }   // tools/study-references.js
            args.brand = BR.attachBrand(j, fl); save(); if (args.brand.length) jlog(j, `brand kit + library: ${args.brand.length} images offered to the plan (logo, app screens, icons, graphics)`); }
          if (fl && fl.fast && j.format !== 'long') { args.fast = fl.fast; jlog(j, `fast mode: at most ${fl.fast.maxThemes || 2} theme(s), ${fl.fast.no3d === false ? '3D allowed' : 'no 3D themes'}${fl.fast.noReview ? ', no frame-check round' : ''}`); }
          if (j.pipeline === PIPELINE.character) { args.characterVideo = true; args.savedCast = CL.promptText(j.castPick || []); jlog(j, 'character video: Claude designs the cast; characters speak their own lines (Omni Flash)' + (args.savedCast ? `; saved characters: ${(j.castPick || []).map(id => (CL.get(id) || {}).name).filter(Boolean).join(', ')}` : '')); }
          if (fl && fl.kb) { jlog(j, 'reading the product knowledge base'); args.kb = await KB.factsFor([j.brief && j.brief.title, j.topic, j.angle, j.brief && j.brief.prompt && j.brief.prompt.slice(0, 300)], { log: m => jlog(j, m) }); }
          if (j.scriptStep && !j.scriptApproved) { await writeScriptDraft(j, args, fl, st); return; }
          // THEMES.md: every channel plans in Lemo Opuscar library themes (exam: board + anime; history: the documentary themes)
          let planPrompt = exam ? examPlanPrompt(args) : histPlanPrompt({ ...args, domain: fl && fl.domain === 'general' ? 'general' : 'history' });
          if (j.fromIdea && !j.scriptApproved) { jlog(j, 'Claude is researching the title on the web, then writing the plan'); planPrompt = `RESEARCH FIRST: before writing anything, use WebSearch and WebFetch to research this video's title properly (several searches; read reliable pages, start with the sources in the brief). Verify every fact, date, number, formula and claim you will use; prefer what you verified over memory. Then write the plan exactly as specified below.

` + planPrompt; }
          const reply = await askClaude(planPrompt, { model: st.claudeModel, timeoutMs: 45 * 60 * 1000, extraArgs: j.fromIdea && !j.scriptApproved ? ID.WEB_TOOLS : [], label: j.scriptApproved ? 'plan (from your script)' : 'plan (research + script)' });
          if (j.scriptApproved) jlog(j, 'plan: made from your approved script, word for word');
          const raw = extractJSON(reply); raw.userMedia = j.media || []; if (j.brief && j.brief.title) raw.title = j.brief.title; if (exam) { raw.domain = 'exam'; raw.look = 'lib'; } else { raw.domain = 'history'; raw.look = 'lib'; }
          raw.avoidOpen = args.openers; if (args.fast) raw.fast = args.fast; if (j.pipeline === 'character') raw.rhythm = 2; /* checked for the on-camera rhythm */ raw.pipeline = j.pipeline; raw.language = fl ? fl.language || 'english' : 'english';
          let v = normalizePlan(raw, j.format);
          const themeErrs = v.errs.filter(FIXABLE);
          if (themeErrs.length) {   // one automatic correction: Claude fixes its own plan against the theme rules
            jlog(j, 'plan breaks the theme rules (' + themeErrs.join('; ') + '): Claude is correcting it');
            try {
              const fixed = extractJSON(await askClaude((exam ? examPlanPrompt(args) : histPlanPrompt({ ...args, domain: fl && fl.domain === 'general' ? 'general' : 'history' })) + `

YOUR PLAN BELOW BREAKS THESE RULES:
- ${themeErrs.join('\n- ')}
Return the complete corrected plan JSON: keep the facts and title; change only the themes that break the rules (style and why) and rewrite the shots of every chapter whose theme you change so they fit that theme (its own shots and look). ${LEN_FIX} ${RHYTHM_FIX}

YOUR PLAN:
${JSON.stringify(v.plan)}`, { model: st.claudeModel, timeoutMs: 30 * 60 * 1000 }));
              keepPlanMeta(raw, fixed); if (j.brief && j.brief.title) fixed.title = j.brief.title;
              const v2 = normalizePlan(fixed, j.format); if (v2.errs.length <= v.errs.length) v = v2;
            } catch (e) { jlog(j, 'theme correction failed: ' + e.message); }
          }
          // the script doctor (lib/v2/scriptcraft.js): scores the script, picks the strongest hook, rewrites weak lines;
          // its version is kept only when it breaks no more rules than the first draft
          if (!j.fixedScript) try {   // never rewrites words the owner wrote or approved
            const d = await scriptDoctor({ plan: v.plan, format: j.format, brief: j.brief, kb: args.kb, character: !!args.characterVideo, log: m => jlog(j, m), model: st.claudeModel });
            if (d) { const v3 = normalizePlan(d.plan, j.format); if (v3.errs.length <= v.errs.length) v = v3; else { jlog(j, 'script doctor: its rewrite broke a rule; the first draft is kept with the scorecard'); v.plan.scriptCard = { ...d.card, rewritten: [], hookSwapped: false }; } }
          } catch (e) { jlog(j, 'script doctor failed: ' + e.message); }
          j.script = v.plan; delete v.plan; j.validation = v;
          setStatus(j, 'script_review', `plan ready: ${j.script.chapters.length} chapters, ${v.lines} lines, ~${Math.round(v.estSeconds / 6) / 10} min, ${(j.script.images || []).length} photos`);
          if (fl && ['video', 'none'].includes(fl.approvals) && !v.errs.length) { setStatus(j, 'queued_render', `plan auto-approved (autoflow "${fl.name}")`); queueRender(j.id); }
        } else {
          throw new Error('Blocked by THEMES.md: the old template engine is retired; only Lemo Opuscar library themes may be used.');
          const reply = await askClaude(scriptPrompt({ format: j.format, theme: j.theme, topic: j.topic, channel: st.channelName, minutes: st.longMinutes, angle: j.angle }), { model: st.claudeModel });
          j.script = extractJSON(reply);
          j.validation = validateScript(j.script, j.format);
          setStatus(j, 'script_review', `script ready: ${j.script.scenes.length} scenes, ~${Math.round(j.validation.estSeconds)} s`);
        }
      } catch (e) {
        // a failed plan is tried again by itself (2 more times, 3 min apart) before it needs the owner
        j.writeTries = (j.writeTries || 0) + 1;
        if (j.writeTries < 3 && !/Blocked by THEMES/.test(e.message)) { setStatus(j, 'writing', `${j.scriptStep && !j.scriptApproved ? "script" : "plan"} failed (${e.message.slice(0, 200)}); trying again by itself in 3 min (try ${j.writeTries + 1} of 3)`); setTimeout(() => { if (job(j.id)?.status === 'writing') queueWrite(j.id); }, 3 * 60 * 1000); }
        else setStatus(j, 'failed', `plan failed${j.writeTries > 1 ? ` ${j.writeTries} times` : ''}: ${e.message}. Press "Rewrite the plan" to try again.`);
      }
    })().finally(() => { writing--; writingNow.delete(id); pump(); });
  }
}

// ---------------- uploads ----------------
function uploader(platform, args, env = {}) {
  return new Promise(resolve => {
    const p = spawn('node', [path.join(ROOT, 'uploaders', platform + '.js'), ...args], { cwd: ROOT, windowsHide: true, env: { ...process.env, ...env } });
    let out = '', err = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('error', e => resolve({ ok: false, error: e.message }));
    p.on('close', () => { const last = out.trim().split(/\r?\n/).pop(); try { resolve(JSON.parse(last)); } catch { resolve({ ok: false, error: (err || out || 'no output').slice(-400) }); } });
  });
}
// HS_TEST_MODE=1: a test copy of the studio (another server or port) that never uploads and never runs channel autopilot
const TEST_MODE = /^(1|true|yes|on)$/i.test(process.env.HS_TEST_MODE || '');
async function publish(j) {
  try { return await publishNow(j); }
  catch (e) { setStatus(j, 'upload_failed', 'upload failed: ' + String(e && e.message || e).slice(0, 300)); }
}
async function publishNow(j) {
  const dir = path.join(ROOT, 'jobs', j.id), st = settings();
  const meta = { title: j.script.title, description: [j.script.description, j.files?.credits].filter(Boolean).join('\n\n').slice(0, 4900), tags: j.script.tags || [], privacy: (j.flowId && FL.getFlow(j.flowId)?.upload.privacy) || st.youtubePrivacy, isShort: j.format === 'short', thumbnail: path.join(dir, 'thumb.jpg'), madeForKids: false };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 1));
  if (TEST_MODE) { j.uploads = { test: { ok: false, error: 'test server: uploads are switched off here (HS_TEST_MODE=1 in config/.env). Download the video from the dashboard, or upload it from the production studio.', at: Date.now() } }; save(); return setStatus(j, 'upload_failed', 'test server: nothing was uploaded'); }
  setStatus(j, 'uploading', 'uploading');
  const targets = j.targets || { youtube: st.youtube, instagram: st.instagram && j.format === 'short', facebook: !!st.facebook };
  for (const pf of ['youtube', 'instagram', 'facebook']) {
    if (!targets[pf] || j.uploads[pf]?.ok) continue;
    const fl = j.flowId ? FL.getFlow(j.flowId) : null, env = CN.envFor(fl, pf);
    if (!env) { j.uploads[pf] = { ok: false, error: `"${fl.name}" has no ${pf} account connected, so nothing was uploaded. Connect it in Settings > YouTube channels (or Channels > Edit > Uploads), then press Retry upload.`, at: Date.now() }; jlog(j, `${pf}: not uploaded, channel has no account`); save(); continue; }
    const r = await uploader(pf, ['upload', path.join(dir, 'final.mp4'), path.join(dir, 'meta.json')], env);
    j.uploads[pf] = { ...r, at: Date.now() }; jlog(j, `${pf}: ${r.ok ? 'uploaded ' + r.url : 'FAILED ' + r.error}`); save();
  }
  const bad = Object.entries(j.uploads).filter(([, r]) => !r.ok);
  setStatus(j, bad.length ? 'upload_failed' : 'published', bad.length ? 'some uploads failed; fix settings and press Retry upload' : 'published');
}

// ---------------- scheduler ----------------
async function runDaily(date = today()) {
  const st = settings(), existing = db().jobs.filter(j => j.date === date && j.slot);
  if (existing.length) return existing;
  note(`creating today's plan (${date}) from theme "${st.activeTheme}"`);
  const t1 = await takeTopic(st.activeTheme), t2 = await takeTopic(st.activeTheme);
  const l1 = createJob({ format: 'long', theme: st.activeTheme, topic: t1, slot: 'long1', date });
  const l2 = createJob({ format: 'long', theme: st.activeTheme, topic: t2, slot: 'long2', date });
  [[l1, 'short1'], [l1, 'short2'], [l2, 'short3'], [l2, 'short4']].forEach(([p, s]) => createJob({ format: 'short', theme: st.activeTheme, topic: p.topic, slot: s, date, parent: p.id }));
  return db().jobs.filter(j => j.date === date && j.slot);
}
const hm = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };
let ticking = false;       // one scheduler tick at a time
let flowTicking = false;   // one channels tick (FL.tick) at a time; it runs apart from the rest of the scheduler
setInterval(async () => {
  if (!WORKER || ticking) return;
  ticking = true;
  try {
    const st = settings(), now = new Date(), mins = now.getHours() * 60 + now.getMinutes(), d = today();
    // each part has its own try: one failing part must not stop the others
    // videos waiting for Google Cloud billing (lib/workers.js): try again every 30 minutes, up to 16 times (8 hours)
    try {
      for (const j of db().jobs.filter(j => j.status === 'on_hold' && j.billingHold && Date.now() - j.billingHold.at > 10 * 60e3)) {
        if (j.billingHold.tries >= 48) { delete j.billingHold; j.issue = issueFor('eligible paid billing account', j.issue, { gaveUp: true }); setStatus(j, 'failed', 'Google Cloud billing still refuses Gemini after 8 hours of trying. Fix Billing in the Google Cloud console, then press "Make it again".'); continue; }
        j.renderTries = 0; setStatus(j, 'queued_render', 'trying again: is Google Cloud billing working now?'); queueRender(j.id);
      }
    } catch (e) { note('scheduler: billing retries: ' + e.message); }
    // nothing is made automatically until the owner creates a channel (a fresh install starts empty)
    // the channels' tick can wait a long time on Claude (usage-limit waits): it runs on its own, never awaited here, so
    // publishing, upload retries and billing retries keep going every 30 s meanwhile
    if (!TEST_MODE && !flowTicking) {   // a test server makes only the videos the owner starts by hand
      flowTicking = true;
      Promise.resolve().then(() => FL.tick(createJob, note)).catch(e => note('scheduler: channels: ' + (e && e.message || e))).finally(() => { flowTicking = false; });
    }
    try {
      for (const j of db().jobs.filter(j => j.status === 'approved')) {
        const due = j.publishNow || j.date < d || (j.publishAt ? mins >= hm(j.publishAt) : j.slot ? mins >= hm((st.publishTimes || {})[j.slot] || '00:00') : true);
        if (due && !publishing.has(j.id)) { publishing.add(j.id); publish(j).finally(() => publishing.delete(j.id)); }
      }
    } catch (e) { note('scheduler: publishing: ' + e.message); }
    // a failed upload (network, YouTube busy) is tried again by itself up to 3 times, 15 min apart; a missing
    // account connection needs the owner, so that one waits for "Try the upload again"
    try {
      for (const j of db().jobs.filter(j => j.status === 'upload_failed' && (j.uploadTries || 0) < 3 && Date.now() - (j.updatedAt || 0) > 15 * 60 * 1000)) {
        const errs = Object.values(j.uploads || {}).filter(r => !r.ok).map(r => String(r.error || ''));
        if (!errs.length || errs.some(e => /account connected|not connected|config missing|not set up|invalid_grant|unauthori[sz]ed|permission|quota|test server|restarted during the upload/i.test(e)) || publishing.has(j.id)) continue;
        j.uploadTries = (j.uploadTries || 0) + 1; jlog(j, `upload: trying again by itself (${j.uploadTries} of 3)`);
        publishing.add(j.id); publish(j).finally(() => publishing.delete(j.id));
      }
    } catch (e) { note('scheduler: upload retries: ' + e.message); }
  } catch (e) { note('scheduler: ' + e.message); }
  finally { ticking = false; }
}, 30 * 1000);
const publishing = new Set();

FL.migrate();
// on start, resume anything interrupted
if (WORKER) for (const j of db().jobs) {
  // a theme fix or theme change cut off by a restart: keep the plan the owner already has instead of writing a new one
  // a script being (re)written (step 1 of a video from a title) never goes to plan review: its draft comes back, or it is written again
  if (j.status === 'writing' && j.scriptStep && !j.scriptApproved) { if (j.scriptDraft && j.scriptDraft.text) setStatus(j, 'script_ready', 'the studio restarted while Claude was rewriting this script; your last script is back. Rewrite it again if needed.'); else queueWrite(j.id); continue; }
  if (j.status === 'writing' && j.script && Array.isArray(j.script.chapters)) { setStatus(j, 'script_review', 'the studio restarted while Claude was changing this plan; the plan is as it was. Change the theme again if needed.'); continue; }
  if (j.status === 'writing') queueWrite(j.id);
  if (j.status === 'rendering' || j.status === 'queued_render') { j.status = 'queued_render'; delete j.lease; if (!j.queuedAt) WK.queued(j); }
  // never upload again by itself: the cut-off upload may have gone through (a second post would be a duplicate)
  if (j.status === 'uploading') { j.uploadTries = 3; setStatus(j, 'upload_failed', 'the studio restarted during the upload — check YouTube/Instagram before retrying'); }
}

// ---------------- HTTP ----------------
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
// the sign-in form's body: ALWAYS settles (too big, cut off, broken or slow: '' after at most 10 s), so a stuck
// request can never hold one of the few sign-in check places (lib/ops.js loginRoute) for good
const loginBody = req => () => new Promise(r => {
  let s = '', done = false;
  const fin = v => { if (done) return; done = true; clearTimeout(t); r(v); };
  const t = setTimeout(() => { fin(''); req.destroy(); }, 10e3);
  req.on('data', d => { if (done) return; s += d; if (s.length > 4096) { fin(''); req.destroy(); } });
  req.on('end', () => fin(s)); req.on('close', () => fin('')); req.on('aborted', () => fin('')); req.on('error', () => fin(''));
});
// "this PC": straight from this machine (OP.isLocal) AND addressed to localhost / 127.0.0.1 on our port, so a web page
// that points its own domain at 127.0.0.1 (DNS rebinding) is not "this PC"
const LOCAL_HOST = new RegExp(`^(localhost|127\\.0\\.0\\.1|\\[::1\\])(:${PORT})?$`, 'i');
const isLocalReq = req => OP.isLocal(req) && LOCAL_HOST.test(String(req.headers.host || ''));
// a browser on this PC: a POST must come from the studio's own page (no Origin/Referer = not a browser page, e.g. a local tool)
function localSameOrigin(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const o = req.headers.origin || req.headers.referer; if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}
// a channel saved from the dashboard: its schedule lists must be lists (a comma text is turned into one); else a message
function flowBodyError(b) {
  for (const k of ['channel', 'schedule', 'upload']) if (b[k] != null && (typeof b[k] !== 'object' || Array.isArray(b[k]))) return `"${k}" must be an object`;
  const S = b.schedule; if (!S) return null;
  for (const k of ['days', 'publishLong', 'publishShort']) {
    if (S[k] == null) continue;
    if (typeof S[k] === 'string') S[k] = S[k].split(',').map(x => x.trim()).filter(Boolean);
    if (!Array.isArray(S[k])) return `schedule.${k} must be a list`;
  }
  return null;   // the values themselves are cleaned by lib/flows.js
}
// a raw file upload saved to disk; a cut-off or failed upload leaves no half file (rejects with e.status 400)
function saveUpload(req, file, max = Infinity) {
  return new Promise((ok, bad) => {
    const part = file + '.part', ws = fs.createWriteStream(part); let size = 0, done = false;   // written aside, so a failed upload keeps the old file
    const fail = msg => { if (done) return; done = true; req.unpipe(ws); ws.destroy(); fs.rm(part, { force: true }, () => {}); bad(bodyErr(400, msg)); };
    req.on('data', d => { size += d.length; if (size > max) { fail('the file is too big'); req.resume(); } });
    req.on('aborted', () => fail('the upload was cut off'));
    req.on('close', () => { if (!req.complete) fail('the upload was cut off'); });
    req.on('error', e => fail('the upload failed: ' + e.message));
    ws.on('error', e => fail('could not save the file: ' + e.message));
    ws.on('finish', () => { if (done) return; try { fs.renameSync(part, file); done = true; ok(size); } catch (e) { fail('could not save the file: ' + e.message); } });
    req.pipe(ws);
  });
}
// routes that take a raw file body instead of JSON
const UPLOAD_ROUTE = /^\/api\/(library\/upload|characters\/upload|eleven\/clone-upload|jobs\/[^/]+\/(media|voice))$/;
// a JSON request body (max 5 MB); bad JSON or a too-big body rejects with e.status 400/413 (the request's catch answers with it)
const BODY_MAX = 5 * 1024 * 1024;
const bodyErr = (status, msg) => Object.assign(new Error(msg), { status });
const body = req => new Promise((ok, bad) => {
  let s = '', n = 0, over = false;
  req.on('data', d => { if (over) return; n += d.length; if (n > BODY_MAX) { over = true; s = ''; return bad(bodyErr(413, 'request too big (max 5 MB)')); } s += d; });
  req.on('end', () => { if (over) return; if (!s.trim()) return ok({}); try { const v = JSON.parse(s); ok(v && typeof v === 'object' ? v : {}); } catch { bad(bodyErr(400, 'the request was not valid JSON')); } });
  req.on('error', e => bad(bodyErr(400, 'request failed: ' + e.message)));
});
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.srt': 'text/plain; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.webm': 'video/webm', '.mov': 'video/quicktime', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8' };
// a file inside base (never base itself or anything outside it, whatever the URL decodes to); null = refuse
function inside(base, rel) {
  let r; try { r = decodeURIComponent(rel); } catch { return null; }
  if (r.includes('\0')) return null;
  const b = path.resolve(base), f = path.resolve(b, r.replace(/^[\\/]+/, ''));
  return f.startsWith(b + path.sep) ? f : null;
}
// the dashboard with the studio's own name and logo (data/brand, lib/appname.js)
function sendDashboard(res) {
  const b = AN.brand(), mark = b.logoDark ? `<img src="/brand/logo-white.png" alt="${b.name.replace(/[<>&"]/g, '')}" class="brandlogo dark">${b.logo ? '<img src="/brand/logo.png" alt="" class="brandlogo light">' : ''}${b.short ? `<span class="brandshort">${b.short.replace(/[<>&]/g, '')}</span>` : ''}` : b.name.replace(/[<>&]/g, '');
  let html = fs.readFileSync(path.join(ROOT, 'dashboard', 'index.html'), 'utf8');
  html = html.replace('<span class="tallydot" id="tdot"></span>AutoTube Studio</button>', `<span class="tallydot" id="tdot"></span>${mark}</button>`)
    .replace('</style>', '.brandlogo{height:26px;width:auto;display:block}.brandlogo.light{display:none}[data-theme="light"] .brandlogo.light{display:block}[data-theme="light"] .brandlogo.dark:not(:only-of-type){display:none}.brandshort{font-weight:600;opacity:.85}</style>')
    .replaceAll('AutoTube Studio', b.name.replace(/[<>&"'`$\\]/g, ''));
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(html);
}
function serveFile(req, res, file, any = false) {
  if (!file || file.includes('\0') || (!any && !path.resolve(file).startsWith(ROOT + path.sep)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: 'not found' });
  const size = fs.statSync(file).size, type = MIME[path.extname(file)] || 'application/octet-stream', range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  // a file that vanishes or cannot be read: answer 404 if nothing was sent yet, else end the response (never crash the studio)
  // the file is closed when the browser drops the request (a video player does this all the time); an open handle would
  // stop Windows from replacing the file later (EPERM when the pace fix or a re-render writes it again)
  const stream = opts => { const s = fs.createReadStream(file, opts).on('error', () => { if (!res.headersSent) send(res, 404, { error: 'not found' }); else res.destroy(); }); res.once('close', () => s.destroy()); return s; };
  if (range) {
    const a = range[1] ? +range[1] : 0, b = range[2] ? Math.min(+range[2], size - 1) : size - 1;
    if (a > b || a >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    const s = stream({ start: a, end: b });
    return s.once('open', () => { res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${a}-${b}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 }); s.pipe(res); });
  }
  const s = stream();
  s.once('open', () => { res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', ...(type.startsWith('text/html') ? { 'Cache-Control': 'no-store' } : {}) }); s.pipe(res); });
}
// after Google/Facebook sign-in: save, then send the browser back to the dashboard page it came from
function backTo(res, ok, msg, back) {
  const q = new URLSearchParams({ cmsg: msg, cok: ok ? '1' : '0', back: back || 'settings' });
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><meta charset=utf-8><title>AutoTube Studio</title><meta http-equiv=refresh content="1;url=http://localhost:${PORT}/?${q}"><body style="background:#0b0c0f;color:#eee;font:16px system-ui;padding:3em"><h2>${ok ? 'Connected' : 'Not connected'}</h2><p>${msg.replace(/[<>&]/g, '')}</p><p>Taking you back to AutoTube Studio...</p></body>`);
}
async function oauthDone(res, fn) { try { const r = await fn(); connections(true).catch(() => {}); return backTo(res, true, r.msg, r.back); } catch (e) { return backTo(res, false, e.message, e.back); } }
let conn = { youtube: null, instagram: null, facebook: null, at: 0 };
async function connections(force) {
  if (force || Date.now() - conn.at > 5 * 60 * 1000) {
    conn.at = Date.now();
    const [y, i, f] = await Promise.all(['youtube', 'instagram', 'facebook'].map(pf => uploader(pf, ['status'], { HS_UPLOADER_ROOT: ROOT })));
    conn.youtube = y; conn.instagram = i; conn.facebook = f;
  }
  return conn;
}

// A plan that breaks the theme rules (e.g. written before a rule changed): Claude changes only its themes, keeps the
// narration, facts and title, and the plan comes back for approval. Runs in the background.
const fixing = new Set();
// every file made for a character video's lines, with its time (the storyboard shows and plays them one by one):
// { <line id>: { frame, clip, voice } }; clip is the cut clip that goes into the video, voice the line's sound in the mix
function madeFiles(j) {
  const dir = path.join(ROOT, 'jobs', j.id), at = rel => { try { return Math.round(fs.statSync(path.join(dir, rel)).mtimeMs); } catch { return 0; } }, out = {};
  for (const l of j.script.chapters.flatMap(c => c.lines)) {
    const f = { frame: at(`char/${l.id}.png`), clip: at(`char/${l.id}.cut.mp4`), voice: at(`voices/${l.id}.wav`) };
    if (f.frame || f.clip || f.voice) out[l.id] = f;
  }
  return out;
}
// the owner asked for one line's frame or clip again (storyboard): a new take with their note, made right away;
// nothing else is made again
const remaking = new Map();   // job id -> line id being made
async function remakeOne(j, lineId, what, note) {
  const line = j.script.chapters.flatMap(c => c.lines).find(l => l.id === lineId);
  const prev = (line.retake && line.retake[what]) || {};
  line.retake = { ...(line.retake || {}), [what]: { n: (prev.n || 0) + 1, ...(note ? { note } : {}) } };
  remaking.set(j.id, lineId); jlog(j, `remake: making the ${what} of ${lineId} again${note ? ` (${note})` : ''}`); save();
  try { await remakeLine(j, lineId, what, m => jlog(j, m)); j.castAt = Date.now(); }
  catch (e) { jlog(j, `remake: ${lineId} failed: ${String(e.message).slice(0, 300)}`); }
  finally { remaking.delete(j.id); j.updatedAt = Date.now(); save(); }
}
async function fixThemes(j) {
  if (fixing.has(j.id)) return; fixing.add(j.id);
  try {
    const before = validate(j), errs = before.errs.filter(FIXABLE); if (!errs.length) return;
    const domain = j.script.domain === 'exam' ? 'exam' : 'history', recent = [...new Set(db().jobs.filter(x => x.flowId === j.flowId && x.id !== j.id && x.script && Array.isArray(x.script.chapters)).slice(-6).flatMap(x => x.script.chapters.map(c => c.style)))];
    setStatus(j, 'writing', 'Claude is fixing the themes of this plan (' + errs.join('; ') + ')');
    const prompt = `You are the director of this video. Its plan (JSON below) breaks these theme rules:
- ${errs.join('\n- ')}

${themeRules(j.format === 'long', domain, recent)}

Return the complete corrected plan JSON, nothing else. Keep the facts, the title, description and tags exactly as they are. ${LEN_FIX} ${RHYTHM_FIX} Change only the "style" (and "why") of the chapters you must change, choosing by content from the themes above; for every chapter whose theme changes, rewrite its shots so they fit the new theme: an "anime" shot becomes a "scene" shot with an "action" written for the new theme's look; keep "at" words. Whiteboard teaching shots (write, quiz, steps, sim, diagram) stay on whiteboard chapters.

THE PLAN:
${JSON.stringify(j.script)}`;
    const fixed = extractJSON(await askClaude(prompt, { model: settings().claudeModel, timeoutMs: 30 * 60 * 1000 }));
    keepPlanMeta(j.script, fixed); fixed.title = j.script.title;
    const v = normalizePlan(fixed, j.format);
    if (v.errs.filter(FIXABLE).length >= errs.length) { setStatus(j, 'script_review', 'theme fix did not help; the plan is unchanged (use Rewrite)'); return; }
    j.script = v.plan; delete v.plan; j.validation = v;
    setStatus(j, 'script_review', 'themes fixed: ' + j.script.chapters.map(c => c.style).join(', ') + '. Check it and approve.');
  } catch (e) { setStatus(j, 'script_review', 'theme fix failed: ' + e.message); }
  finally { fixing.delete(j.id); save(); }
}
// The owner changed some chapters' themes on the plan page. Claude rewrites ONLY those chapters' shots for the new
// theme; narration, facts and the owner's theme choice stay. If Claude fails, the plan is kept with simple shots.
async function rethemeChapters(j, changed) {
  if (fixing.has(j.id)) return; fixing.add(j.id);
  const want = Object.fromEntries(changed.map(i => [i, j.script.chapters[i].style]));
  const list = changed.map(i => { const t = themeOf(want[i]); return `- chapter ${i + 1}: now "${t.slug}" (${t.name}). Look: ${t.look}. Shot types it can draw: ${t.shots.join(', ')}. Never: ${t.never}`; }).join('\n');
  setStatus(j, 'writing', 'Claude is redrawing ' + changed.map(i => `chapter ${i + 1} as ${want[i]}`).join(', ') + ' (your theme change; narration stays)');
  const keep = () => { for (const i of changed) j.script.chapters[i].style = want[i]; };
  try {
    const prompt = `You are the director of this video. The owner changed the theme of some chapters:
${list}

Return the complete plan JSON, nothing else. Rules:
- Keep every chapter's "style" EXACTLY as it is in the plan (the owner chose them). Do not change any other chapter.
- In the changed chapters only, rewrite each line's "shots" so they use only the shot types listed for the new theme and fit its look: an "anime" shot becomes a "scene" shot with an "action" written for the new theme. Keep every "at" word, and keep "say" word for word.
- Update "why" of the changed chapters in one short sentence. Keep the facts, title, description and tags exactly as they are.
${FILM_RULES}

THE PLAN:
${JSON.stringify(j.script)}`;
    const fixed = extractJSON(await askClaude(prompt, { model: settings().claudeModel, timeoutMs: 30 * 60 * 1000 }));
    for (const k of ['domain', 'look', 'userMedia', 'title', 'description', 'tags']) if (j.script[k] !== undefined) fixed[k] = j.script[k];
    if (!Array.isArray(fixed.chapters) || fixed.chapters.length !== j.script.chapters.length) throw new Error('Claude returned a different number of chapters');
    j.script = fixed; keep();
    const v = validate(j); j.script = v.plan; delete v.plan; j.validation = v; keep();
    setStatus(j, 'script_review', 'theme changed: ' + changed.map(i => `chapter ${i + 1} is now ${want[i]}`).join(', ') + '. Check it and approve.');
  } catch (e) {
    keep(); const v = validate(j); j.script = v.plan; delete v.plan; j.validation = v; keep();
    setStatus(j, 'script_review', `theme changed, but Claude could not redraw the shots (${e.message.slice(0, 200)}); the chapter uses simple shots. Change it again or press Rewrite.`);
    problem(`"${j.script.title || j.topic}": theme change could not redraw the shots: ${e.message.slice(0, 200)}`, j.id);
  } finally { fixing.delete(j.id); save(); }
}
// the reviewer's changes from the storyboard: notes for the whole video and/or for single shots ("c-l-s" = chapter, line,
// shot, all from 0). Claude changes ONLY what was asked and keeps the rest of the plan; the storyboard is redone after.
async function reviseWithNotes(j, notes, shotNotes) {
  if (fixing.has(j.id)) return; fixing.add(j.id);
  const afterVideo = j.status === 'video_review';   // notes on the finished video: the video is made again right after
  const sc = j.script, fl = j.flowId ? FL.getFlow(j.flowId) : null;
  const asks = Object.entries(shotNotes || {}).map(([k, txt]) => {
    const [c, l, s] = k.split('-').map(Number), ln = sc.chapters[c] && sc.chapters[c].lines[l], sh = ln && ln.shots[s];
    return sh ? `- chapter ${c + 1}, line ${l + 1} ("${ln.say}"), shot ${s + 1} (now: ${sh.img ? 'image ' + sh.img + (sh.zoom ? ' zoom ' + sh.zoom : '') + '; ' : ''}${sh.text ? 'on screen "' + sh.text + '"; ' : ''}${sh.action || ''}): ${txt}` : null;
  }).filter(Boolean);
  const brand = (j.media || []).filter(m => m.brand || m.kind === 'image').map(m => `- ${m.id}: ${m.brand ? '' : "OWNER'S PHOTO: "}${m.desc}`).join('\n');   // brand kit + the owner's own uploads
  const themes = fl && fl.fast && Array.isArray(fl.fast.themes) ? fl.fast.themes.join(', ') : '';
  setStatus(j, 'writing', `Claude is applying your ${afterVideo ? 'notes on the video' : 'storyboard changes'}` + (asks.length ? ` (${asks.length} shot note(s))` : ''));
  try {
    const prompt = `You are the ${afterVideo ? 'editor' : 'director'} of this video ad. The owner ${afterVideo ? 'watched the finished video' : 'reviewed the storyboard'} and wants these changes:
${notes ? `FOR THE WHOLE VIDEO: ${notes}\n` : ''}${asks.length ? `FOR SINGLE SHOTS:\n${asks.join('\n')}\n` : ''}
Return the complete plan JSON, nothing else. Rules:
- Change exactly what the owner asked, as well as you can; keep everything else as it is (other chapters, lines, shots, title, description, tags).
- If a note changes what is said, rewrite that "say" naturally in the same language and style; keep facts true (no invented features, numbers or offers).
- A shot may use one of these real images in "img" (with "zoom" set to one of its zoom targets when a field must be readable), never a made-up screen:
${brand || '(none)'}
${themes ? `- Every chapter "style" must be one of: ${themes}.` : ''}
${afterVideo ? EDIT_TOOLS + '\n' : ''}${FILM_RULES}

THE PLAN:
${JSON.stringify(sc)}`;
    const fixed = extractJSON(await askClaude(prompt, { model: settings().claudeModel, timeoutMs: 30 * 60 * 1000 }));
    if (!Array.isArray(fixed.chapters) || !fixed.chapters.length) throw new Error('Claude returned no chapters');
    keepPlanMeta(sc, fixed);
    j.script = fixed;
    const v = validate(j); j.script = v.plan; delete v.plan; j.validation = v;
    jlog(j, 'storyboard changes applied' + (notes ? ': ' + notes.slice(0, 160) : '') + (asks.length ? ` (+${asks.length} shot note(s))` : ''));
    if (afterVideo && !v.errs.length) { setStatus(j, 'queued_render', 'your notes are applied: the video is being made again (unchanged clips are reused)'); queueRender(j.id); }
    else setStatus(j, 'script_review', 'your changes are in the plan and the storyboard. Check it again, then approve.');
  } catch (e) {
    j.script = sc; setStatus(j, 'script_review', `your changes could not be applied (${String(e.message).slice(0, 200)}); the plan is as it was. Try again.`);
    problem(`"${sc.title || j.topic}": storyboard changes could not be applied: ${String(e.message).slice(0, 200)}`, j.id);
  } finally { fixing.delete(j.id); save(); }
}
// what a new user still has to do (shown on the welcome card); only says whether things exist, never their values
function setupStatus() {
  const has = f => { try { return fs.existsSync(f); } catch { return false; } };
  let eleven = !!process.env.ELEVENLABS_API_KEY; try { const k = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'elevenlabs.json'), 'utf8')); eleven = eleven || !!(k.apiKey || k.key); } catch {}
  return {
    claude: !!process.env.ANTHROPIC_API_KEY || has(path.join(process.env.USERPROFILE || process.env.HOME || '', '.claude', '.credentials.json')),
    library: has(path.join(settings().libraryPath || '', 'core', 'render', 'video.mjs')),
    youtube: has(path.join(ROOT, 'config', 'youtube_client.json')),
    eleven,
  };
}
// Delete a video for good: its record and its jobs/<id> folder. withIdea also removes the idea it came from;
// otherwise that idea goes back to "new" so it can be made again. Not while it is being rendered or uploaded.
function dropJob(j, withIdea) {
  if (['rendering', 'uploading'].includes(j.status)) return 'It is being ' + (j.status === 'rendering' ? 'made' : 'uploaded') + ' right now. Delete it when that has finished.';
  db().jobs = db().jobs.filter(x => x.id !== j.id);
  for (const r of ID.runs()) for (const i of r.ideas.slice()) if (i.jobId === j.id) {
    if (withIdea) r.ideas = r.ideas.filter(x => x !== i); else { delete i.jobId; delete i.jobStatus; i.status = 'new'; }
  }
  save();
  try { fs.rmSync(path.join(ROOT, 'jobs', j.id), { recursive: true, force: true }); } catch (e) { note('could not remove the folder of ' + j.id + ': ' + e.message); }
  return null;
}
// characters approved before the character library existed are kept in it too (idempotent)
try { for (const j of db().jobs) if (j.pipeline === PIPELINE.character && j.castOk) for (const m of castOf(j.script)) if (j.castOk[m.id] === castKey(m)) CL.saveFromJob(j, m); save(); } catch (e) { console.log('characters: ' + e.message); }
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname, M = req.method;
  // behind a path of another site (Caddy: radar.margbooks.com/autotube-studio): links, redirects and the cookie get the path back
  const basePre = BP.prefixOf(req); if (basePre) BP.wrap(res, basePre);
  // other PCs may only reach the worker API and job files, and only with the worker token; the dashboard stays private to this PC
  // other devices: render workers use the worker token; people use the dashboard password (node tools/set-password.js)
  if (p === '/healthz') { const lp = limitPause(); return send(res, 200, { ok: true, uptimeMin: Math.round(process.uptime() / 60), freeGB: OP.freeGB(), claudeLimitUntil: lp ? new Date(lp).toISOString() : null, publicUrl: isLocalReq(req) ? TN.publicUrl() : undefined }); }
  if (p === '/brand/logo.png' || p === '/brand/logo-white.png') return serveFile(req, res, AN.logoFile(p.endsWith('white.png')));
  const workerReq = (p.startsWith('/api/worker/') || p.startsWith('/jobs/')) && WK.authOk(req);
  if (isLocalReq(req) && !workerReq && !localSameOrigin(req)) { res.writeHead(403); return res.end('blocked: request from another site'); }
  // a JSON API call must say it is JSON: a plain cross-site form cannot (file uploads and the worker API have their own rules)
  if (M === 'POST' && p.startsWith('/api/') && !p.startsWith('/api/worker/') && !UPLOAD_ROUTE.test(p) && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return send(res, 415, { error: 'send this request as JSON (Content-Type: application/json)' });
  if (!isLocalReq(req) && !workerReq) {
    if (!OP.loginOn()) { res.writeHead(403); return res.end('AutoTube Studio: this PC only. To open it from other devices, set a password on the server: node tools/set-password.js'); }
    if (await OP.loginRoute(req, res, p, loginBody(req))) return;
    req.user = OP.signedIn(req);
    if (!req.user) { if (p.startsWith('/api/')) return send(res, 401, { error: 'sign in first' }); res.writeHead(302, { Location: '/login' }); return res.end(); }
    if (!OP.sameOrigin(req)) { res.writeHead(403); return res.end('blocked: request from another site'); }
    // roles (lib/users.js): viewers only look, editors make videos, admins do everything
    if (!US.allowed(req.user.role, M, p)) { if (p.startsWith('/api/')) return send(res, 403, { error: `Your role (${req.user.role}) cannot do this. Ask an admin.` }); res.writeHead(403); return res.end('Your role cannot open this.'); }
    if (M === 'POST' && p.startsWith('/api/') && !p.startsWith('/api/worker/')) console.log(`team: ${req.user.email} (${req.user.role}) ${p}`);
  } else if (!workerReq) req.user = { email: 'this PC', role: 'admin', local: true };
  if (p.startsWith('/api/worker/')) { try { await WK.handle(req, res, p, body, send); } catch (e) { if (!res.headersSent) send(res, e.status || 500, { error: e.message }); } return; }
  try {
    // ---- account connection (OAuth callbacks land here) ----
    if ((p === '/' && u.searchParams.get('state') && CN.isPending(u.searchParams.get('state'))) || p === '/oauth/meta') return oauthDone(res, () => p === '/' ? CN.googleCallback(u.searchParams) : CN.metaCallback(u.searchParams));
    const cs = /^\/connect\/(google|meta)\/start$/.exec(p);
    if (cs) { try { const to = cs[1] === 'google' ? CN.googleStart(u.searchParams.get('scope'), u.searchParams.get('back')) : CN.metaStart(u.searchParams.get('scope'), u.searchParams.get('back')); res.writeHead(302, { Location: to }); return res.end(); } catch (e) { return backTo(res, false, e.message, u.searchParams.get('back')); } }
    // ---- ElevenLabs voice ----
    if (p.startsWith('/eleven-sample/')) return serveFile(req, res, path.join(EL.SAMPLES, path.basename(decodeURIComponent(p))));
    if (p === '/api/eleven' && M === 'GET') return send(res, 200, EL.info());
    // one calendar for every channel: past videos (with status and links) and what each channel will make next
    if (p === '/api/calendar' && M === 'GET') {
      const back = Math.min(60, +u.searchParams.get('back') || 14), ahead = Math.min(90, +u.searchParams.get('days') || 35), byDate = new Map();
      const add = (date, dow, it) => { if (!byDate.has(date)) byDate.set(date, { date, dow, items: [] }); byDate.get(date).items.push(it); };
      for (const f of FL.flows()) for (const d of FL.calendar(f, ahead, back).days) {
        for (const j of d.jobs) add(d.date, d.dow, { ...j, flowId: f.id, channel: f.name });
        for (const q of d.planned) add(d.date, d.dow, { ...q, planned: true, flowId: f.id, channel: f.name });
      }
      const t0 = new Date(); t0.setDate(t0.getDate() - back); const from = t0.toISOString().slice(0, 10);
      for (const j of db().jobs.filter(j => !j.flowId && j.date >= from)) add(j.date, new Date(j.date + 'T12:00:00').getDay(), { id: j.id, format: j.format, title: (j.script && j.script.title) || j.topic, topic: j.topic, status: j.status, publishAt: j.publishAt, flowId: null, channel: 'Made by hand' });
      return send(res, 200, { channels: FL.flows().map(f => ({ id: f.id, name: f.name, enabled: f.enabled })), days: [...byDate.values()].sort((a, b) => a.date < b.date ? -1 : 1) });
    }
    // month plan: dated titles a channel makes on their day (lib/flows.js runFlow); the owner edits a title, its themes or its day
    const monm = /^\/api\/flows\/([^/]+)\/month$/.exec(p);
    if (monm) {
      const f = FL.getFlow(monm[1]); if (!f) return send(res, 404, { error: 'no such channel' });
      if (M === 'GET') return send(res, 200, { month: f.month || {}, themes: themesFor(f.domain === 'exam' ? 'exam' : 'history').map(t => ({ slug: t.slug, name: t.name })) });
      if (M === 'POST') { try { const mb = await body(req); return send(res, 200, { ok: true, item: FL.editMonth(f, mb.date, mb.id, mb) }); } catch (e) { return send(res, 400, { error: e.message }); } }
    }
    const calm = /^\/api\/flows\/([^/]+)\/calendar$/.exec(p);
    if (calm && M === 'GET') { const f = FL.getFlow(calm[1]); return f ? send(res, 200, FL.calendar(f, +u.searchParams.get('days') || 28)) : send(res, 404, { error: 'no such channel' }); }
    // ---- Manual edit (dashboard): the finished video's lines, words, edits and film strips (lib/strips.js) ----
    const edm = /^\/api\/jobs\/([^/]+)\/editor$/.exec(p);
    if (edm && M === 'GET') { const j = job(edm[1]); if (!j) return send(res, 404, { error: 'no job' }); try { const d = await editorData(j); return d ? send(res, 200, d) : send(res, 409, { error: 'This video has no finished cut to edit yet.' }); } catch (e) { return send(res, 500, { error: e.message }); } }
    // ---- Studio rules (lib/rules.js): the fixed numbers behind every video ----
    const ruleLists = () => ({ voices: [...EL.voiceOptions().map(v => [v.value, v.label]), ...RULES.BUILT_IN_VOICES.map(v => [v, v + ' (built-in, free)'])], logos: LIB.list().filter(x => x.kind === 'logo').map(x => [x.id, x.name, `/library/${encodeURIComponent(x.file)}`]) });
    if (p === '/api/health' && M === 'GET') { const sum = healthNow(); return send(res, 200, { services: sum, banner: HEALTH.banner(db().jobs, sum) }); }
    if (p === '/api/health/gemini-key' && M === 'POST') {   // save (or remove) the AI Studio key, then check it with one free call
      const key = String((await body(req)).key || '').trim();
      if (key && !/^[A-Za-z0-9_.\-]{30,80}$/.test(key)) return send(res, 400, { error: 'That does not look like a Gemini API key (AI Studio keys start with "AIza" or "AQ.").' });
      let check = null;
      if (key) {
        try { const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } }); const t = await r.json().catch(() => ({}));
          if (!r.ok) return send(res, 400, { error: 'Google did not accept this key: ' + ((t.error && t.error.message) || r.status) });
          const names = (t.models || []).map(m => m.name.split('/').pop()); check = { models: names.length, omni: names.some(n => /omni/.test(n)), banana: names.some(n => /banana|image/.test(n)) };
        } catch (e) { return send(res, 502, { error: 'Could not reach Google to check the key: ' + e.message }); }
      }
      const envF = path.join(ROOT, 'config', '.env'); let txt = ''; try { txt = fs.readFileSync(envF, 'utf8'); } catch { }
      const KEYLINE = /^[ \t]*GEMINI_API_KEY[ \t]*=.*$/m;
      txt = KEYLINE.test(txt) ? txt.replace(KEYLINE, 'GEMINI_API_KEY=' + key) : txt.replace(/\s*$/, '\n') + 'GEMINI_API_KEY=' + key + '\n';
      fs.mkdirSync(path.dirname(envF), { recursive: true }); fs.writeFileSync(envF, txt);
      if (key) process.env.GEMINI_API_KEY = key; else delete process.env.GEMINI_API_KEY;
      note(key ? 'Gemini API key saved (Services)' : 'Gemini API key removed (Services)');
      return send(res, 200, { ok: true, set: !!key, tail: key ? key.slice(-4) : null, check });
    }
    if (p === '/api/rules' && M === 'GET') return send(res, 200, { groups: RULES.rulesView(ruleLists()) });
    if (p === '/api/rules' && M === 'POST') { const rb = await body(req); return send(res, 200, { groups: RULES.saveRules(rb.values || {}, !!rb.reset, ruleLists()) }); }
    // ---- saved characters (lib/character/library.js) ----
    if (p === '/api/characters' && M === 'GET') return send(res, 200, { items: CL.list(), channels: FL.flows().map(f => ({ id: f.id, name: f.name })) });
    if (p === '/api/characters/update' && M === 'POST') { try { const cb = await body(req); return send(res, 200, CL.update(cb.id, cb)); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/characters/upload' && M === 'POST') {   // the owner's own photo becomes a saved character
      const tmp = path.join(ROOT, 'data', 'characters', 'upload_' + Date.now() + path.extname(String(req.headers['x-filename'] || '.png')).toLowerCase());
      try { fs.mkdirSync(path.dirname(tmp), { recursive: true }); await saveUpload(req, tmp, 30 * 1048576); const h = k => decodeURIComponent(String(req.headers['x-' + k] || ''));
        const c = CL.addFromPhoto(tmp, { name: h('name'), role: h('role'), look: h('look'), voice: h('voice'), setting: h('setting'), channel: h('channel') || 'all' }); note(`character ${c.name} added from a photo`); return send(res, 200, c); }
      catch (e) { return send(res, e.status || 400, { error: e.message }); } finally { fs.rm(tmp, { force: true }, () => {}); }
    }
    if (p === '/api/characters/remove' && M === 'POST') { const cb = await body(req); return send(res, 200, { ok: CL.remove(cb.id) }); }
    if (p.startsWith('/characters/')) return serveFile(req, res, path.join(ROOT, 'data', 'characters', path.basename(decodeURIComponent(p))));
    // ---- the content library (lib/library.js) ----
    if (p === '/api/library' && M === 'GET') {
      const kits = FL.flows().filter(f => f.brandKit).map(f => ({ flow: f.id, name: f.name, items: BR.kitOf(f).map(x => ({ file: x.file, desc: x.desc, role: x.role || 'image', url: `/brandkit/${f.id}/${x.file.split('/').map(encodeURIComponent).join('/')}` })) }));
      return send(res, 200, { items: LIB.list(), kinds: LIB.KINDS, tags: LIB.TAGS, kits, channels: FL.flows().map(f => ({ id: f.id, name: f.name })) });
    }
    if (p === '/api/library/upload' && M === 'POST') { try { return send(res, 200, await LIB.addFromRequest(req, { name: decodeURIComponent(req.headers['x-filename'] || 'file'), kind: req.headers['x-kind'], desc: decodeURIComponent(req.headers['x-desc'] || ''), channel: decodeURIComponent(req.headers['x-channel'] || 'all') })); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/library/update' && M === 'POST') { try { const lb = await body(req); return send(res, 200, LIB.update(lb.id, lb)); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/library/remove' && M === 'POST') { const lb = await body(req); return send(res, 200, { ok: LIB.remove(lb.id) }); }
    if (p.startsWith('/library/')) return serveFile(req, res, path.join(LIB.LIB_DIR, path.basename(decodeURIComponent(p))));
    const bk = /^\/brandkit\/([^/]+)\/(.+)$/.exec(p);
    if (bk) { const f = FL.getFlow(bk[1]); if (!f || !f.brandKit) return send(res, 404, { error: 'not found' }); const file = inside(path.resolve(ROOT, f.brandKit), bk[2]); return file ? serveFile(req, res, file, true) : send(res, 404, { error: 'not found' }); }
    // ---- the cost tracker (lib/costs.js) ----
    if ((p === '/api/costs' || p === '/api/costs.csv') && M === 'GET') {
      const jobsMeta = db().jobs.map(j => ({ id: j.id, title: (j.script && j.script.title) || (j.brief && j.brief.title) || j.topic || j.id, flowId: j.flowId || null, channel: (j.flowId && FL.getFlow(j.flowId)?.name) || '', format: j.format, status: j.status, pipeline: j.pipeline || 'classic', at: j.updatedAt || Date.now() }));
      const q = Object.fromEntries(['from', 'to', 'channel', 'service', 'format', 'pipeline', 'job'].map(k => [k, u.searchParams.get(k) || '']).filter(([, v]) => v));
      const rep = COSTS.costReport(jobsMeta, q);
      if (p === '/api/costs.csv') { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="autotube-costs.csv"' }); return res.end(COSTS.costCsv(rep)); }
      return send(res, 200, { ...rep, channels: FL.flows().map(f => ({ id: f.id, name: f.name })), elevenRate: +settings().elevenUsdPer1kChars || 0 });
    }
    if (p === '/api/eleven/clone-upload' && M === 'POST') { try { return send(res, 200, await EL.cloneUpload(req, decodeURIComponent(req.headers['x-name'] || ''), decodeURIComponent(req.headers['x-filename'] || ''))); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/connect' && M === 'GET') return send(res, 200, await CN.status(u.searchParams.get('scope'), uploader));
    if (p === '/' || p === '/index.html') return AN.branded() ? sendDashboard(res) : serveFile(req, res, path.join(ROOT, 'dashboard', 'index.html'));
    if (p.startsWith('/jobs/') || p.startsWith('/previews/')) { const pv = p.startsWith('/previews/'), file = inside(path.join(ROOT, pv ? 'dashboard/previews' : 'jobs'), p.slice(pv ? 10 : 6)); return file ? serveFile(req, res, file) : send(res, 404, { error: 'not found' }); }
    let sm = /^\/style-(preview|poster)\/([a-z0-9-]+)\.(mp4|jpg)$/.exec(p);
    if (sm) { const st = styleOf(sm[2]); const f = st && (sm[1] === 'preview' ? st.previewPath : st.posterPath); return f ? serveFile(req, res, f, true) : send(res, 404, { error: 'no preview' }); }
    if (p === '/api/styles') return send(res, 200, listStyles().map(({ previewPath, posterPath, ...x }) => ({ ...x, previewUrl: x.hasPreview ? `/style-preview/${x.slug}.mp4` : null, posterUrl: posterPath ? `/style-poster/${x.slug}.jpg` : null, presetImg: x.preset ? { h: `/previews/${x.preset}_h.jpg`, v: `/previews/${x.preset}_v.jpg` } : null })));
    if (p === '/api/state') {
      const jobs = db().jobs.slice(-200).map(({ log, script, ...j }) => ({ ...j, title: script?.title, styles: script?.chapters ? script.chapters.map(c => c.style) : undefined, logTail: (log || []).slice(-1)[0] }));
      const nextOf = f => { try { return FL.nextRun(f); } catch { return null; } };   // one broken channel must not break the whole dashboard
      return send(res, 200, { flows: FL.flows().map(f => ({ ...f, next: nextOf(f), jobs: db().jobs.filter(j => j.flowId === f.id).length })), packs: PACKS, v2styles: V2STYLES, settings: publicSettings(settings()), themes: db().themes, jobs, activity: activity.slice(0, 40), queues: { writing: writeQ.length + writing, rendering: WK.stats().rendering + WK.stats().waiting }, me: req.user || null, workers: { ...WK.stats(), token: req.user?.role === 'admin' ? WK.token() : undefined, lan: !!settings().lanWorkers, ips: WK.lanAddresses(), port: PORT }, connections: conn, elevenVoices: EL.voiceOptions(), today: today(), publicUrl: TN.publicUrl(), setup: setupStatus(), problems, limitUntil: limitPause(), health: (() => { const sum = healthNow(); return { services: sum, banner: HEALTH.banner(db().jobs, sum) }; })(), testMode: TEST_MODE, themeList: { exam: themesFor('exam').map(t => ({ slug: t.slug, name: t.name, use: t.use })), history: themesFor('history').map(t => ({ slug: t.slug, name: t.name, use: t.use })) }, scriptAgent: Object.fromEntries(FL.flows().map(f => [f.id, SA.configOf(f.id)])), ideaRuns: ID.runs().slice(-30).map(r => ({ ...r, ideas: r.ideas.map(i => ({ ...i, jobStatus: i.jobId ? job(i.jobId)?.status : undefined })) })) });
    }
    if (p === '/api/problems/clear') { problems.length = 0; return send(res, 200, { ok: true }); }
    if (p === '/api/connections') return send(res, 200, await connections(true));
    const m = /^\/api\/jobs\/([^/]+)(?:\/(\w[\w-]*))?$/.exec(p);
    // narration script to read aloud, and the user's own voice recording
    // the creator's own photos / video clips for a draft video, then "start" writes the plan around them
    const mm = /^\/api\/jobs\/([^/]+)\/(media|media-remove|start)$/.exec(p);
    if (mm && M === 'POST') {
      const j = job(mm[1]); if (!j) return send(res, 404, { error: 'no job' });
      if (mm[2] === 'media') {
        const name = String(req.headers['x-filename'] || 'file'), ext = path.extname(name).toLowerCase(), kind = /^\.(jpe?g|png|webp|bmp|tiff?)$/.test(ext) ? 'image' : /^\.(mp4|mov|webm|mkv|avi|m4v)$/.test(ext) ? 'video' : null;
        if (!kind) return send(res, 400, { error: 'use a photo (jpg, png, webp) or a video (mp4, mov, webm)' });
        j.media = j.media || []; const id = 'u' + String(1 + Math.max(0, ...j.media.map(m => +(/^u(\d+)$/.exec(m.id) || [, 0])[1]))).padStart(2, '0'); fs.mkdirSync(path.join(ROOT, 'jobs', j.id, 'media'), { recursive: true });
        const file = 'media/' + id + ext; await saveUpload(req, path.join(ROOT, 'jobs', j.id, file));
        let dur = 0; if (kind === 'video') { try { dur = +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(ROOT, 'jobs', j.id, file)]).toString().trim() || 0; } catch {} }
        j.media.push({ id, file, kind, name, dur, desc: decodeURIComponent(String(req.headers['x-desc'] || '')) || name }); jlog(j, `added your ${kind} ${name} as ${id}`); save(); return send(res, 200, j);
      }
      if (mm[2] === 'media-remove') { const b2 = await body(req); j.media = (j.media || []).filter(m => m.id !== b2.id); save(); return send(res, 200, j); }
      if (mm[2] === 'start') { if (j.status !== 'draft') return send(res, 400, { error: 'already started' }); setStatus(j, 'writing', 'planning the video around your content'); queueWrite(j.id); return send(res, 200, j); }
    }
    const vm = /^\/api\/jobs\/([^/]+)\/(narration\.txt|voice|voice-remove)$/.exec(p);
    if (vm) {
      const j = job(vm[1]); if (!j || (!j.script && vm[2] === 'narration.txt')) return send(res, 404, { error: 'no job or plan yet' });
      if (vm[2] === 'narration.txt') {
        const said = (j.script.chapters || []).flatMap((c, ci) => [c.title ? `\n— ${c.title.join(': ')} —\n` : '', ...c.lines.map(l => l.say)]).filter(Boolean).join('\n\n');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${j.id}-narration.txt"` });
        return res.end(`${j.script.title}\n\nRead each paragraph in order, calmly, with a short pause between paragraphs. Stumbles are fine: just repeat the sentence.\n\n${said}\n`);
      }
      if (vm[2] === 'voice-remove' && M === 'POST') { delete j.voiceFile; jlog(j, 'own recording removed: the AI voice will be used'); save(); return send(res, 200, j); }
      if (vm[2] === 'voice' && M === 'POST') {
        const ext = (path.extname(String(req.headers['x-filename'] || '')).toLowerCase().match(/^\.(wav|mp3|m4a|aac|ogg|flac|webm|mp4)$/) || ['.wav'])[0];
        const dir = path.join(ROOT, 'jobs', j.id); fs.mkdirSync(dir, { recursive: true });
        const file = 'myvoice' + ext, size = await saveUpload(req, path.join(dir, file), 500 * 1024 * 1024);
        j.voiceFile = file; jlog(j, `own recording uploaded (${(size / 1048576).toFixed(1)} MB): it will replace the AI voice`); save();
        return send(res, 200, j);
      }
    }
    if (m && M === 'GET') { const j = job(m[1]); if (!j) return send(res, 404, { error: 'no job' }); return send(res, 200, j.pipeline === PIPELINE.character && j.script && Array.isArray(j.script.chapters) ? { ...j, castHas: Object.fromEntries(castOf(j.script).map(m => [m.id, fs.existsSync(path.join(ROOT, 'jobs', j.id, 'char', 'cast', m.id + '.png'))])), prompts: videoPrompts(j.script), made: madeFiles(j), remaking: remaking.get(j.id) || null } : j); }   // a character video also shows its exact Gemini prompts and every frame, clip and voice made so far
    if (p === '/api/me' && M === 'GET') return send(res, 200, { ...(req.user || {}), loginOn: OP.loginOn(), team: US.any() });
    if (p === '/api/users' && M === 'GET') { if (req.user?.role !== 'admin') return send(res, 403, { error: 'admins only' }); return send(res, 200, { users: US.list().map(US.pub), roles: US.ROLES, mail: MAIL.mailReady(), publicUrl: process.env.HS_PUBLIC_URL || TN.publicUrl() || '' }); }
    if (M !== 'POST') return send(res, 404, { error: 'not found' });
    const b = await body(req);
    const em = /^\/api\/eleven\/(key|settings|check|clone-extracted|sample|remove|add-id)$/.exec(p);
    if (em && M === 'POST') { try { const a = em[1]; return send(res, 200, a === 'key' ? EL.saveKey(b.apiKey) : a === 'settings' ? EL.saveSettings(b) : a === 'check' ? await EL.check() : a === 'clone-extracted' ? await EL.cloneExtracted(b.name) : a === 'sample' ? await EL.sample(b.voiceId) : a === 'remove' ? EL.removeVoice(b.voiceId) : EL.addVoiceId(b.voiceId, b.name)); } catch (e) { return send(res, 400, { error: e.message }); } }
    const ca = /^\/api\/connect\/(google-client|meta-app|meta-select|meta-token|disconnect|test)$/.exec(p);
    if (ca && M === 'POST') { const a = ca[1], sc = b.scope || 'studio'; let r;
      if (a === 'google-client') r = CN.saveGoogleClient(sc, b); else if (a === 'meta-app') r = CN.saveMetaApp(sc, b); else if (a === 'meta-select') r = CN.metaSelect(sc, b.pageId);
      else if (a === 'meta-token') r = await CN.metaToken(sc, b.token); else if (a === 'disconnect') r = CN.disconnect(sc, b.what); else r = CN.startTest(sc, b.platform, uploader);
      if (sc === 'studio') connections(true).catch(() => {}); return send(res, 200, r); }
    if (p === '/api/settings') { const { remote, workerToken, ...patch } = b; const before = settings().renderSlots; const r = saveSettings(patch); if (patch.renderSlots != null && +patch.renderSlots !== +before) WK.restartLocal(PORT); return send(res, 200, publicSettings(r)); }   // the password and worker token are never set from here
    if (p === '/api/flows') { const bad = flowBodyError(b); if (bad) return send(res, 400, { error: bad }); let f =b.id ? FL.getFlow(b.id) : null; if (!f) { f = FL.defaultFlow(); FL.flows().push(f); } const keep = { id: f.id, runs: f.runs, used: f.used, createdAt: f.createdAt, month: f.month }, was = { channel: f.channel, schedule: f.schedule, upload: f.upload }; Object.assign(f, b, keep); if (b.channel) f.channel = { ...was.channel, ...b.channel }; if (b.schedule) f.schedule = { ...was.schedule, ...b.schedule }; if (b.upload) f.upload = { ...was.upload, ...b.upload }; save(); return send(res, 200, f); }
    const fm = /^\/api\/flows\/([^/]+)\/(delete|run|research|connections)$/.exec(p);
    if (fm) { const f = FL.getFlow(fm[1]); if (!f) return send(res, 404, { error: 'no such autoflow' });
      if (fm[2] === 'delete') { FL.flows().splice(FL.flows().indexOf(f), 1); save(); return send(res, 200, { ok: true }); }
      if (fm[2] === 'run') { const ds = b.date || today(); delete f.runs[ds]; const js = await FL.runFlow(f, ds, createJob, note); return send(res, 200, { jobs: js.map(j => j.id) }); }
      if (fm[2] === 'research') return send(res, 200, { topics: await FL.researchTopics(f, +b.n || 12) });
      if (fm[2] === 'connections') return send(res, 200, await CN.status(f.id, uploader)); }
    if (p === '/api/themes') { // {name, topics?}
      let th = theme(b.name); if (!th) { th = { name: b.name, topics: [] }; db().themes.push(th); }
      if (Array.isArray(b.topics)) th.topics = b.topics;
      if (b.shortStyle && styleOf(b.shortStyle)) th.shortStyle = b.shortStyle;
      if (b.pack && PACKS[b.pack]) th.pack = b.pack;
      if (b.longStyle) { if (styleOf(b.longStyle)?.mode !== 'fast') return send(res, 400, { error: 'Long videos need a fast template style (AI-built styles are for Shorts only)' }); th.longStyle = b.longStyle; }
      save(); return send(res, 200, th);
    }
    if (p === '/api/themes/delete') { db().themes = db().themes.filter(t => t.name !== b.name); save(); return send(res, 200, { ok: true }); }
    if (p === '/api/topics/suggest') return send(res, 200, { topics: await suggestTopics(b.theme) });
    if (p === '/api/run-daily') return send(res, 200, { jobs: (await runDaily(b.date || today())).map(j => j.id) });
    // Settings > Claude: sign-in state, sign in on this computer, API key, test (never returns the key or the account email)
    if (p === '/api/claude/status') return send(res, 200, await CA.status(!!b.fresh));
    if (p === '/api/claude/login') { if (!isLocalReq(req)) return send(res, 400, { error: 'Sign in on the computer that runs AutoTube Studio (the browser opens there), or use an API key.' }); return send(res, 200, CA.login(b.mode)); }
    if (p === '/api/claude/logout') { if (!isLocalReq(req)) return send(res, 400, { error: 'Sign out on the computer that runs AutoTube Studio.' }); return send(res, 200, await CA.logout()); }
    if (p === '/api/claude/key') { try { return send(res, 200, CA.setKey(b.key)); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/claude/test') return send(res, 200, await CA.test());
    if (p === '/api/ideas') { try { return send(res, 200, ID.startRun(b, note)); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/users') {   // Settings > Team (admins only: lib/users.js allowed())
      if (req.user?.role !== 'admin') return send(res, 403, { error: 'admins only' });
      try {
        if (b.action === 'add') { const u = US.add(b); note(`team: ${u.email} added as ${u.role}`); }
        else if (b.action === 'update') US.update(b.id, { role: b.role, name: b.name, disabled: b.disabled, password: b.password });
        else if (b.action === 'remove') US.remove(b.id);
        else return send(res, 400, { error: 'unknown action' });
        return send(res, 200, { users: US.list().map(US.pub) });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/me/password') {   // anyone signed in with an email changes their own password
      if (!req.user || !req.user.id) return send(res, 400, { error: 'Only a team account (email sign-in) has its own password.' });
      const u = await US.check(req.user.email, String(b.current || '')); if (!u) return send(res, 400, { error: 'The current password is wrong.' });
      try { US.update(u.id, { password: b.password }); } catch (e) { return send(res, 400, { error: e.message }); }
      return send(res, 200, { ok: true, note: 'Password changed. Sign in again on your other devices.' });
    }
    if (p === '/api/script-agent') { try { return send(res, 200, SA.setConfig(b.flowId, b)); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (p === '/api/script-agent/run') { if (!FL.getFlow(b.flowId)) return send(res, 404, { error: 'channel not found' }); SA.runFor(b.flowId, { note, n: b.n }).catch(e => note('script agent: ' + e.message)); return send(res, 200, { ok: true }); }
    if (p === '/api/ideas/retry') { const r = ID.findRun(b.run); if (!r) return send(res, 404, { error: 'not found' }); db().ideaRuns = ID.runs().filter(x => x !== r); if (r.agent) { SA.runFor(r.flowId, { note, n: r.n }).catch(e => note('script agent: ' + e.message)); return send(res, 200, { ok: true }); } return send(res, 200, ID.startRun({ prompt: r.prompt, flowId: r.flowId, format: r.format, n: r.n }, note)); }
    if (p === '/api/ideas/delete') { db().ideaRuns = ID.runs().filter(x => x.id !== b.run); save(); return send(res, 200, { ok: true }); }
    if (p === '/api/ideas/remove') {   // one idea; with video: true its video goes too
      const r = ID.findRun(b.run), i = r?.ideas.find(x => x.id === b.id); if (!i) return send(res, 404, { error: 'idea not found' });
      const j = i.jobId && db().jobs.find(x => x.id === i.jobId);
      if (b.video && j) { const why = dropJob(j, true); if (why) return send(res, 400, { error: why }); }
      else { r.ideas = r.ideas.filter(x => x !== i); if (j) delete j.fromIdea; save(); }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/ideas/import') {   // Ideas > Import CSV: the owner's own titles (+ description, + script); "make" approves them all at once
      try {
        const r = ID.importRun({ flowId: b.flowId, rows: b.rows, format: b.format === 'long' ? 'long' : 'short', pipeline: b.pipeline === PIPELINE.character ? PIPELINE.character : PIPELINE.classic, name: b.name });
        let made = 0;
        if (b.make) for (const i of r.ideas) { approveIdea(r, i, i.format, i.type, b.castPick); made++; }
        note(`ideas: ${r.ideas.length} titles imported from a CSV${made ? `, ${made} plans being written` : ''}`);
        return send(res, 200, { run: r.id, ideas: r.ideas.length, made });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/ideas/reject') { const i = ID.findRun(b.run)?.ideas.find(x => x.id === b.id); if (i && i.status === 'new') { i.status = 'rejected'; save(); } return send(res, 200, { ok: true }); }
    if (p === '/api/ideas/approve') {   // the owner picked a title: Claude researches it and writes the plan (it then waits for plan approval as usual)
      const r = ID.findRun(b.run), i = r?.ideas.find(x => x.id === b.id);
      if (!i) return send(res, 404, { error: 'idea not found' }); if (i.jobId) return send(res, 400, { error: 'already approved' });
      return send(res, 200, approveIdea(r, i, b.format === 'long' ? 'long' : b.format === 'short' ? 'short' : i.format, b.pipeline || (r.csv ? i.type : undefined), b.castPick));
    }
    if (p === '/api/jobs' && b.mode === 'script') {   // the owner pastes a finished script: it goes to "Script ready" as it is, then the usual plan / video steps
      const fl = b.flowId ? FL.getFlow(b.flowId) : null; if (!fl && !FL.flows().length) return send(res, 400, { error: 'Create a channel first (Channels > Add a channel).' });
      const title = String(b.title || '').replace(/\s+/g, ' ').trim().slice(0, 100), script = String(b.script || '').replace(/\r/g, '').trim().slice(0, 20000);
      if (!title) return send(res, 400, { error: 'Give the video a title first.' });
      if (script.split(/\s+/).filter(Boolean).length < 8) return send(res, 400, { error: 'Paste the full script (it looks empty or too short).' });
      const pipeline = b.pipeline === PIPELINE.character ? PIPELINE.character : PIPELINE.classic, format = b.format === 'long' ? 'long' : 'short';
      const j = createJob({ format, theme: fl ? fl.channel.niche : settings().activeTheme, topic: title, date: today(), flowId: fl ? fl.id : null, mode: 'brief', brief: { title, prompt: `The owner wrote the full script: it is said WORD FOR WORD (see FIXED NARRATION); plan the visuals around it.${b.prompt ? '\nNotes from the owner: ' + String(b.prompt).slice(0, 2000) : ''}` }, pipeline, castPick: Array.isArray(b.castPick) ? b.castPick : [], scriptStep: true, fixedScript: script });
      note(`${format} "${title}": your pasted script, waiting in Script ready`);
      return send(res, 200, j);
    }
    if (p === '/api/jobs') { const fl = b.flowId ? FL.getFlow(b.flowId) : null; if (!fl && !FL.flows().length) return send(res, 400, { error: 'Create a channel first (Channels > Add a channel).' }); const mode = b.mode || 'auto'; let topic = b.topic; if (mode === 'auto' && !topic && fl) { if (!fl.topics.length) await FL.researchTopics(fl); topic = fl.topics.shift(); fl.used.push(topic); save(); } if (mode === 'brief' && !topic) topic = b.title; const j = createJob({ format: b.format || 'short', theme: fl ? fl.channel.niche : (b.theme || settings().activeTheme), topic: topic || 'A surprising true story', date: today(), style: b.style || null, flowId: fl ? fl.id : null, mode, brief: mode === 'brief' || b.title || b.prompt ? { title: b.title || '', prompt: b.prompt || '' } : null, draft: mode === 'own', pipeline: b.pipeline, castPick: b.castPick }); if (mode === 'own') { j.voiceFirst = !!b.voiceFirst; save(); } return send(res, 200, j); }
    if (m) {
      const j = job(m[1]); if (!j) return send(res, 404, { error: 'no job' });
      const a = m[2];
      if (a === 'script') {   // a plan saved by hand: only a real plan, only while the plan (or the video) waits for the owner
        if (!b.script || typeof b.script !== 'object' || !Array.isArray(b.script.chapters) || !b.script.chapters.length) return send(res, 400, { error: 'This plan has no chapters, so it was not saved. Reload the video and try again.' });
        if (!['script_review', 'failed', 'rejected', 'video_review'].includes(j.status)) return send(res, 409, { error: 'The plan can be changed only while it waits for you (Plan ready, Video ready, failed or rejected).' });
        if (fixing.has(j.id)) return send(res, 409, { error: 'Claude is still redrawing this plan (theme change). Wait until it says Plan ready, then change it.' });
      }
      if (a === 'script' && isV2(j) && j.script && (j.script.look === 'lib') && b.script && Array.isArray(b.script.chapters) && b.script.chapters.length === (j.script.chapters || []).length) {
        // the owner changed a chapter's theme on the plan page: Claude redraws only those chapters' shots in the new theme
        const changed = b.script.chapters.map((c, i) => c.style !== j.script.chapters[i].style ? i : -1).filter(i => i >= 0);
        if (changed.length) {
          const bad = changed.map(i => b.script.chapters[i].style).find(s => !themeOf(s)); if (bad) return send(res, 400, { error: `"${bad}" is not a Lemo Opuscar library theme` });
          if (j.status !== 'script_review' && j.status !== 'failed' && j.status !== 'rejected') return send(res, 400, { error: 'Themes can be changed while the plan waits for you (Plan ready). This video is already past that step.' });
          j.ownerThemes = { ...(j.ownerThemes || {}), ...Object.fromEntries(changed.map(i => [i, b.script.chapters[i].style])) };
          j.script = b.script; save(); rethemeChapters(j, changed); return send(res, 200, j);
        }
      }
      if (a === 'script') { j.script = b.script; const v = validate(j); setTimeout(() => prepareReview(j), 50); if (isV2(j)) { j.script = v.plan; delete v.plan; } j.validation = v; jlog(j, 'script edited'); save(); return send(res, 200, j); }
      // the owner's own edits (dashboard "Edit video"): per line trim / speed / gap / subtitle text, and the subtitle look.
      // Nothing is generated again, so a finished video is made again from its saved clips and voices at no Gemini cost.
      if (a === 'edit') {
        if (!['script_review', 'video_review', 'failed'].includes(j.status) || !j.script) return send(res, 409, { error: 'Only a plan or a finished video waiting for review can be edited.' });
        const lines = new Map(j.script.chapters.flatMap(c => c.lines).map(l => [l.id, l])); let n = 0;
        for (const [id, e] of Object.entries(b.lines || {})) {
          const l = lines.get(id); if (!l || !e) continue; n++;
          for (const k of LINE_EDIT_KEYS) if (k in e) { if (e[k] === null || e[k] === '') delete l[k]; else l[k] = e[k]; }
        }
        if (b.captions !== undefined) j.script.captions = b.captions;
        if (b.music !== undefined) { if (!b.music || b.music === 'auto') delete j.script.music; else j.script.music = String(b.music); }
        // the narrator voice of this video (the plan's Voice panel): an ElevenLabs voice of the account or a built-in one
        if (b.voice !== undefined) {
          const ok = !b.voice || RULES.BUILT_IN_VOICES.includes(b.voice) || EL.voiceOptions().some(v => v.value === b.voice);
          if (!ok) return send(res, 400, { error: 'That voice is not in your ElevenLabs voices.' });
          if (b.voice) j.voice = b.voice; else delete j.voice;
        }
        // the logo on the video: a library item or a picture of this video is copied in as media/logo.<ext>
        if (b.logo !== undefined) {
          if (!b.logo) delete j.script.logo;
          else {
            const lg = { ...(j.script.logo || {}), ...b.logo }, src = String(b.logo.from || '');
            if (src.startsWith('library:')) { const it = LIB.get(src.slice(8)); if (!it) return send(res, 400, { error: 'that logo is not in the library any more' }); const ext = path.extname(it.file), rel = 'media/logo' + ext; fs.mkdirSync(path.join(ROOT, 'jobs', j.id, 'media'), { recursive: true }); fs.copyFileSync(LIB.fileOf(it), path.join(ROOT, 'jobs', j.id, rel)); lg.src = rel; lg.name = it.name; }
            else if (src.startsWith('media:')) { const m = (j.media || []).find(x => x.id === src.slice(6)); if (!m) return send(res, 400, { error: 'no such picture in this video' }); lg.src = m.file; lg.name = m.name; }
            delete lg.from; j.script.logo = lg;
          }
        }
        const v = validate(j); if (isV2(j)) { j.script = v.plan; delete v.plan; } j.validation = v;
        jlog(j, `edited by hand: ${n} line(s)${b.captions !== undefined ? ', subtitle look' : ''}${b.logo !== undefined ? ', logo' : ''}${b.music !== undefined ? ', music' : ''}${b.voice !== undefined ? ', voice ' + (b.voice || 'default') : ''}`);
        if (b.remake && j.status !== 'script_review' && !v.errs.length) { j.renderTries = 0; setStatus(j, 'queued_render', 'your edits are applied: the video is being made again from the saved clips'); queueRender(j.id); }
        save(); return send(res, 200, j);
      }
      if (a === 'remake') {
        const what = b.what === 'frame' ? 'frame' : 'clip', line = j.script && j.script.chapters.flatMap(c => c.lines).find(l => l.id === b.id);
        if (j.pipeline !== PIPELINE.character || !line || !line.speaker || line.speaker === 'narrator') return send(res, 400, { error: 'Only a character line has a frame and a clip to make again.' });
        if (!['script_review', 'video_review', 'failed', 'rejected'].includes(j.status)) return send(res, 409, { error: 'Wait until the video is made, then make a line again.' });
        if (remaking.has(j.id)) return send(res, 409, { error: `Still making ${remaking.get(j.id)} again. Wait a minute.` });
        if (!castApproved(j) || !geminiReady()) return send(res, 400, { error: 'Approve the cast first.' });
        remakeOne(j, line.id, what, String(b.note || '').trim().slice(0, 300));
        return send(res, 200, j);
      }
      if (a === 'approve-script') {
        if (fixing.has(j.id) || j.status === 'writing') return send(res, 409, { error: 'Claude is still changing this plan (themes). Wait until it says Plan ready, check it, then approve.' });
        if (j.pipeline === PIPELINE.character) { const why = !geminiReady() ? GEMINI_SETUP : !castApproved(j) ? 'approve every character first (top of the plan)' : ''; if (why) return send(res, 400, { error: 'This character video cannot be made yet: ' + why + '.' }); }
        if (isV2(j) && (j.script || {}).look !== 'lib') return send(res, 400, { error: 'Blocked by THEMES.md: this plan does not use a Lemo Opuscar library theme. Only the themes in lib/v2/themes.js may be rendered. Reject it and make a new plan.' });
        { const v = validate(j); if (isV2(j)) { j.script = v.plan; delete v.plan; } j.validation = v; }
        if (isV2(j) && (j.validation.errs || []).some(FIXABLE)) { save(); fixThemes(j); return send(res, 409, { error: 'This plan needs a fix first (' + j.validation.errs.filter(FIXABLE).join('; ') + '). Claude is fixing it now, keeping the facts (about a minute). It comes back as "Plan ready": check it and approve again.' }); }
        if (j.validation.errs.length) return send(res, 400, { error: j.validation.errs.join('; ') });
        setStatus(j, 'queued_render', 'script approved'); queueRender(j.id);
        return send(res, 200, j);
      }
      if (a === 'cast-photo' || a === 'cast-use') {   // make a new character's photo (after reading its prompt), or cast a saved character instead
        const m = castOf(j.script).find(x => x.id === b.id); if (j.pipeline !== PIPELINE.character || !m) return send(res, 400, { error: 'No such character in this video.' });
        if (!['script_review', 'failed', 'rejected'].includes(j.status)) return send(res, 409, { error: 'The cast can be changed while the plan waits for you.' });
        if (a === 'cast-use') { try { CL.useSaved(j, m.id, b.savedId); } catch (e) { return send(res, 400, { error: e.message }); } const v = validate(j); if (isV2(j)) { j.script = v.plan; delete v.plan; } j.validation = v; jlog(j, `cast: ${m.name} is the saved character now`); }
        else { if (!geminiReady()) return send(res, 400, { error: GEMINI_SETUP }); j.castPhotoAsk = [...new Set([...(j.castPhotoAsk || []), m.id])]; jlog(j, `cast: photo of ${m.name} asked for`); }
        save(); await prepareReview(j); return send(res, 200, j);
      }
      if (a === 'cast-ok' || a === 'cast-change') {   // the owner's verdict on one character's photo
        const m = castOf(j.script).find(x => x.id === b.id); if (j.pipeline !== PIPELINE.character || !m) return send(res, 400, { error: 'No such character in this video.' });
        if (a === 'cast-ok' && !fs.existsSync(path.join(ROOT, 'jobs', j.id, 'char', 'cast', m.id + '.png'))) return send(res, 409, { error: `${m.name} has no photo yet. Make the photo first, then approve it.` });
        if (a === 'cast-ok') { j.castOk = { ...j.castOk, [m.id]: castKey(m) }; const c = CL.saveFromJob(j, m); jlog(j, `cast: ${m.name} approved${c ? ' and kept in Characters' : ''}`); save(); prepareReview(j); return send(res, 200, j); }
        const noteText = String(b.note || '').trim().slice(0, 800); if (!noteText) return send(res, 400, { error: 'Write what to change about this character.' });
        try {   // Claude rewrites the character from the note, a new photo is made
          const nm = extractJSON(await askClaude(castChangePrompt(m, noteText), { model: settings().claudeModel, timeoutMs: 5 * 60 * 1000 }));
          if (!nm.name || !nm.look || !nm.voice) throw new Error('Claude returned an incomplete character');
          Object.assign(m, { name: nm.name, role: nm.role || m.role, look: nm.look, voice: nm.voice, setting: nm.setting || m.setting });
          j.castPhotoAsk = [...new Set([...(j.castPhotoAsk || []), m.id])];   // the owner asked for a change: the new photo is made now
          jlog(j, `cast: ${m.name} changed: ${noteText.slice(0, 160)}`); save(); await prepareReview(j); return send(res, 200, j);
        } catch (e) { return send(res, 500, { error: 'Could not change the character: ' + e.message }); }
      }
      if (a === 'revise') {   // storyboard review: notes for the whole video and per shot
        if (!isV2(j) || !j.script || !Array.isArray(j.script.chapters)) return send(res, 400, { error: 'This plan cannot be changed this way.' });
        if (fixing.has(j.id) || j.status === 'writing') return send(res, 409, { error: 'Claude is already changing this plan. Wait until it says the plan is ready.' });
        if (!['script_review', 'video_review', 'failed', 'rejected'].includes(j.status)) return send(res, 409, { error: 'Only a plan or a finished video waiting for review can be changed.' });
        const notes = String(b.notes || '').trim().slice(0, 3000), shots = Object.fromEntries(Object.entries(b.shots || {}).filter(([k, v]) => /^\d+-\d+-\d+$/.test(k) && String(v).trim()).map(([k, v]) => [k, String(v).trim().slice(0, 800)]));
        if (!notes && !Object.keys(shots).length) return send(res, 400, { error: 'Write what to change first (for the whole video or under a shot).' });
        reviseWithNotes(j, notes, shots); return send(res, 200, j);
      }
      if (a === 'script-save' || a === 'script-approve') {   // the owner's edited script; approve = make the plan from exactly these words
        if (j.status !== 'script_ready' || !j.scriptDraft) return send(res, 409, { error: 'There is no script waiting for you on this video.' });
        const text = String(b.text == null ? j.scriptDraft.text : b.text).replace(/\r/g, '').trim();
        const c = parseDraft(text, j.pipeline === PIPELINE.character, RULES.rule('wordsPerMinute'));
        if (!c.lines.length) return send(res, 400, { error: 'The script is empty. Write at least one line.' });
        if (text !== j.scriptDraft.text) { j.scriptDraft.text = text; j.scriptDraft.edited = Date.now(); jlog(j, `script: your changes saved (${c.lines.length} lines, ${c.words} words)`); }
        if (a === 'script-save') { save(); return send(res, 200, j); }
        j.fixedScript = text; j.scriptApproved = true; j.writeTries = 0; j.script = null;
        setStatus(j, 'writing', `script approved (${c.lines.length} lines, ~${c.seconds} s): Claude is making the plan from it (themes, scenes${j.pipeline === PIPELINE.character ? ', characters' : ''}, shots)`); queueWrite(j.id); return send(res, 200, j);
      }
      if (a === 'script-rewrite') {   // Claude writes the script again, with the owner's notes
        if (!['script_ready', 'failed'].includes(j.status) || !j.scriptStep) return send(res, 409, { error: 'The script can be rewritten while it waits for you.' });
        if (b.text && j.scriptDraft) j.scriptDraft.text = String(b.text).trim();
        j.scriptNotes = String(b.notes || '').slice(0, 1000) || 'Write a stronger version.'; j.writeTries = 0; j.scriptApproved = false; delete j.fixedScript; j.script = null; delete j.issue;   // the old plan goes: a new one is made from the new script
        setStatus(j, 'writing', 'Claude is rewriting the script' + (b.notes ? ': ' + String(b.notes).slice(0, 200) : '')); queueWrite(j.id); return send(res, 200, j);
      }
      if (a === 'back-to-script') {   // from the plan back to its script (change the words, then a new plan is made)
        if (!j.scriptStep || !['script_review', 'failed', 'rejected'].includes(j.status)) return send(res, 409, { error: 'Only a plan waiting for you can go back to its script.' });
        j.scriptDraft = { ...(j.scriptDraft || { hooks: [], cast: [], sources: [] }), text: j.fixedScript || (j.scriptDraft && j.scriptDraft.text) || '' };
        j.scriptApproved = false; delete j.fixedScript; delete j.issue;
        setStatus(j, 'script_ready', 'back to the script: change it, then approve it to make a new plan'); return send(res, 200, j);
      }
      if (a === 'as-normal') {
        if (['rendering', 'uploading', 'writing'].includes(j.status)) return send(res, 409, { error: 'Put the video on hold first.' });
        if (writingNow.has(j.id) || fixing.has(j.id)) return send(res, 409, { error: 'Claude is still writing this plan. Wait until it is ready.' });
        j.pipeline = 'classic'; delete j.castOk; delete j.castPhotoAsk; delete j.issue; delete j.billingHold; delete j.progress; j.writeTries = 0; delete j.ownerThemes; j.script = null;
        setStatus(j, 'writing', 'made as a normal video instead (narrator voice over theme scenes, no character clips): Claude is writing the new plan'); queueWrite(j.id); return send(res, 200, j);
      }
      if (a === 'regenerate') {
        // a "writing" video with no write running or queued (stuck, or waiting for its automatic retry) may be written again
        if (['rendering', 'uploading'].includes(j.status) || writingNow.has(j.id) || writeQ.includes(j.id) || fixing.has(j.id)) return send(res, 409, { error: j.status === 'rendering' ? 'This video is being made right now. Put it on hold first, then write it again.' : j.status === 'uploading' ? 'This video is being uploaded right now. Wait until that has finished.' : 'Claude is already writing this plan. Wait until it is ready.' });
        j.writeTries = 0; delete j.ownerThemes; delete j.issue; j.script = null; j.topic = b.topic || j.topic; setStatus(j, 'writing', 'regenerating script' + (b.notes ? ': ' + b.notes : '')); if (b.notes) j.angle = (j.angle ? j.angle + '. ' : '') + 'Editor notes: ' + b.notes; queueWrite(j.id); return send(res, 200, j); }
      if (a === 'style') {
        const st = styleOf(b.style); if (!st) return send(res, 400, { error: 'unknown style' });
        if (j.format === 'long' && st.mode === 'ai') return send(res, 400, { error: 'AI-built styles are for Shorts only. Pick a fast style for long videos.' });
        j.style = b.style; jlog(j, 'style set to ' + st.name); save(); return send(res, 200, j);
      }
      if (a === 'thumbnail') { if (!isV2(j) || !j.files) return send(res, 400, { error: 'finish the video first' }); const { makeThumbnail } = await import('./lib/v2/thumb.js'); const dir = path.join(ROOT, 'jobs', j.id); let TL = null; try { TL = JSON.parse(fs.readFileSync(path.join(dir, 'timeline.js'), 'utf8').replace(/^window.TL=/, '').replace(/;s*$/, '')); } catch {} const r = await makeThumbnail({ dir, plan: j.script, TL, channel: j.channelName || settings().channelName, text: b.text || undefined }); if (b.text) j.script.thumbText = b.text; j.updatedAt = Date.now(); jlog(j, 'thumbnail remade: "' + r.text + '"'); save(); return send(res, 200, j); }
      // hold: take a waiting or in-progress video out of the queue (its plan and files stay); resume puts it back
      // a hold by the owner stays until Resume: it also ends the automatic billing retries (an on_hold video can be held this way)
      if (a === 'hold') { if (!['queued_render', 'rendering', 'on_hold'].includes(j.status)) return send(res, 400, { error: 'Only a video that is waiting or being made can be put on hold.' }); delete j.lease; delete j.billingHold; j.issue = { ...PAUSED, since: Date.now(), at: Date.now(), saved: savedSummary(j) }; setStatus(j, 'on_hold', 'on hold: it will not be made until you press Resume'); return send(res, 200, j); }
      if (a === 'resume') { if (j.status !== 'on_hold') return send(res, 400, { error: 'This video is not on hold.' }); delete j.issue; delete j.billingHold; j.renderTries = 0; setStatus(j, 'queued_render', 'resumed: back in the queue'); queueRender(j.id); return send(res, 200, j); }
      if (a === 'rerender') {
        if (!j.script || !Array.isArray(j.script.chapters) || !j.script.chapters.length) return send(res, 409, { error: 'This video has no plan yet — use Write again.' });
        if (!['failed', 'video_review', 'rejected', 'on_hold', 'queued_render'].includes(j.status)) return send(res, 409, { error: 'Only a finished, failed, rejected, held or waiting video can be made again.' });
        // already waiting in the queue (an issue card's "Make it again"): fresh tries and no old problem, same place in the queue
        if (j.status === 'queued_render') { j.renderTries = 0; delete j.issue; delete j.billingHold; jlog(j, 'make it again: already waiting in the queue, tries reset'); save(); return send(res, 200, j); }
        // the owner rejected it, or asked for a finished video again: direct the scenes again (a retry after a failure or hold reuses them)
        if (['rejected', 'video_review'].includes(j.status)) j.forceDirect = true;
        j.renderTries = 0; delete j.issue; delete j.billingHold; setStatus(j, 'queued_render', 're-render requested'); queueRender(j.id); return send(res, 200, j); }
      if (a === 'approve-video') { if (!['video_review', 'approved'].includes(j.status)) return send(res, 409, { error: 'Only a finished video waiting for you can be approved.' }); j.targets = { youtube: !!b.youtube, instagram: !!b.instagram, facebook: !!b.facebook }; j.publishNow = !!b.now; setStatus(j, 'approved', b.now ? 'approved, publishing now' : `approved, will publish at ${settings().publishTimes[j.slot] || 'next check'}`); return send(res, 200, j); }
      if (a === 'retry-upload') { j.uploadTries = 0; setStatus(j, 'approved', 'retrying upload'); j.publishNow = true; return send(res, 200, j); }
      if (a === 'reject') { setStatus(j, 'rejected', 'rejected' + (b.reason ? ': ' + b.reason : '')); return send(res, 200, j); }
      if (a === 'delete') { const why = dropJob(j, !!b.idea); return why ? send(res, 400, { error: why }) : send(res, 200, { ok: true }); }
    }
    send(res, 404, { error: 'unknown endpoint' });
  } catch (e) { if (!res.headersSent) send(res, e.status || 500, { error: e.message }); else res.destroy(); }
}).listen(PORT, process.env.HS_HOST || (settings().lanWorkers || OP.loginOn() ? '0.0.0.0' : '127.0.0.1'), () => { note(`AutoTube Studio running: http://localhost:${PORT}` + (OP.loginOn() ? ' (other devices: sign in with the dashboard password)' : '')); OP.startHousekeeping(note); TN.startTunnel(PORT, note, OP.loginOn); connections(true).catch(() => {}); pump(); if (WORKER) WK.startLocal(PORT); });
WK.init({ setStatus, jlog, onRendered, note });
ID.recover();
OP.setPublicBase(() => process.env.HS_PUBLIC_URL || TN.publicUrl());   // reset links point here (lib/ops.js /forgot)
if (WORKER) SA.start(note);   // the daily script agent (lib/scriptagent.js)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'exit']) process.on(sig, () => { try { save(); } catch {} TN.stopTunnel(); WK.stopLocal(); if (sig !== 'exit') process.exit(0); });
// one bad request or a failed background step must not take the whole studio down (the supervisor restarts it if it does die)
process.on('unhandledRejection', e => note('error (kept running): ' + String(e && e.stack || e).slice(0, 400)));
process.on('uncaughtException', e => { note('crash: ' + String(e && e.stack || e).slice(0, 400)); try { save(); } catch {} process.exit(1); });
