// Script agent (owner, 2026-12-11): every day it writes fresh, bold ("crazy") Short scripts for a channel and puts them on the
// Ideas page as a list, each with its FULL script. The owner approves one -> it becomes a video whose script waits in
// "Script ready" for edits (same path as a CSV row with a script), then the plan, then the video.
// NO REPEATS: every script it ever wrote is remembered (approved, rejected or ignored alike): its title, premise, format,
// product area and a word fingerprint. The prompt lists them, the formats and product areas rotate (least used first), and
// a finished script too close to an old one is dropped before the owner sees it.
// Formats were learned from the most viewed Indian billing / ERP ads and the channels of their makers (research 2026-12-11):
// everyday-life skits with the product as the twist get the reach; plain feature lists get the fewest views.
import crypto from 'crypto';
import { db, save, settings, today } from './store.js';
import { askClaude, extractJSON } from './claude.js';
import * as FL from './flows.js';
import * as KB from './kb.js';
import { NARRATOR_NAME } from './v2/scriptcraft.js';

const id = () => crypto.randomBytes(4).toString('hex');
const WEB_TOOLS = ['--allowedTools', 'WebSearch', 'WebFetch'];

// the formats it rotates through; each day it takes the ones used least
// (no news-anchor / breaking-news parody: Google's video model refuses realistic people presenting fake news, 2026-12-14)
export const FORMATS = {
  shaadi_twist: 'FAMILY-EVENT SKIT: a wedding, puja, birthday or family dinner; a relative says one innocent line and the business pain pops out of it; the product lands as the punchline at about 60-70%.',
  ghar_vs_dukaan: 'HOME CLASH: a spouse, child or parent catches the owner stressed about the shop at home (phone at dinner, diary under the pillow); a funny argument, the product settles it.',
  object_talks: 'THE OBJECT TALKS: an old object of the shop (the bahi-khata, the calculator, the bill book, the drawer of slips) speaks in first person, dramatic or jealous, because it is being replaced. Absurd, deadpan.',
  deadpan_absurd: 'ABSURD PREMISE, DEADPAN: an impossible situation played completely straight (a shop where the customer does the accounts; a munim who memorises 3,000 entries and shows off), one wink at the end.',
  pov: 'POV REEL: "POV: ..." a first-person moment every shopkeeper knows (the 31st night, the GST notice, the customer who says "baad mein deta hoon"); fast cuts, inner voice vs reality.',
  court_case: 'COURTROOM / DEBATE: two things argue their case (Diary vs App, Udhaar vs Cash, Old munim vs New system) before a judge; the verdict is the call to action.',
  horror_parody: 'HORROR / THRILLER PARODY: spooky music, a ghost that turns out to be an unpaid udhaar or a missing bill; the product is the exorcist. Funny, never really scary.',
  game_show: 'QUIZ-SHOW PARODY: a made-up quiz show; the shopkeeper must answer "kitna udhaar baaki hai?" in 10 seconds; lifeline is the product. No real show names or hosts.',
  time_travel: 'TIME TRAVEL: a 1995 munim lands in a 2026 shop (or the reverse) and is shocked; the culture clash is the joke, the product is the new normal.',
  rapid_fire: 'RAPID FIRE / WRONG ANSWERS ONLY: quick questions to a shopkeeper ("Udhaar kahan likhte ho?" "Deewar pe"), funny wrong answers, then one right answer.',
  reframe: 'REFRAME MONOLOGUE: one person flips a common belief in the first line ("Business mehnat ki kami se nahi, ... se doobta hai"), then proves it with one concrete moment.',
  myth_buster: 'MYTH BUSTER: "Log kehte hain ..." three common myths about software / GST / accounting for small shops, each busted in one line with the truth.',
  dilemma_explainer: 'SHOP DILEMMA EXPLAINER: a real question shopkeepers search ("X ya Y, kaunsa sahi?", "ye rule mujh pe lagta hai?"), answered clearly in 3 beats by a character; the product helps with the last beat. (These get the best organic views on competitor channels.)',
  before_after: 'BEFORE / AFTER SPLIT: the same day of the same shop twice, chaos vs calm, cut side by side with the same lines; one change made the difference.',
  festival_moment: 'FESTIVAL / MOMENT: tied to the nearest festival, season, cricket match, exam result day or GST deadline (find it by research); the mood of the moment carries the story.',
  customer_revenge: 'CUSTOMER SIDE: the story told from the customer\'s side (the customer who waited for a bill, the supplier who chased a payment); the shop owner wins them back.',
  vasooli_series: 'RECURRING CHARACTER EPISODE: a funny recurring shopkeeper character with one strong habit (over-polite collector, over-careful counter, show-off) in a new episode; the habit is the joke.',
};

// product areas it rotates through (what the script is about); the facts come from the knowledge base and the brand kit
export const AREAS = [
  'udhaar and payments to collect, payment reminders', 'stock that expires or does not move', 'GST bill / invoice made and shared fast',
  'GST returns and reports at the deadline', 'e-invoice and e-way bill', 'purchase bills and supplier payments', 'profit and the day\'s sales at a glance',
  'the business on phone, tablet and laptop (anywhere)', 'staff and many users in one business', 'help and support when stuck', 'cash and bank balance clear',
];

// what competitor channels post and what works (research 2026-12-11; patterns only, never copy)
const MARKET = `WHAT WORKS IN THIS MARKET (research on the most viewed Indian billing / accounting / ERP ads and their channels):
- The ads with the most reach (crores of views) are everyday-life skits: a wedding, a father scolding, a family trip, a child asking "papa ka secret"; the business pain shows up inside a normal life moment and the product arrives late, as the twist or the punchline.
- Plain feature lists and screen demos get the fewest views (a few thousand).
- On their own channels the best organic Shorts answer real shop dilemmas ("thermal ya A4 printer?", "HSN 4 digit ya 6?", "1 lakh UPI ke baad charge lagega?").
- Lines that stick: a rhythm of three ("na ..., na ..., na ..."), a belief flipped in line 1, a 3-5 word brand line at the end.
- Indian brand reels in 2026 lean on humour: absurd premises played deadpan, self-roasting, moment marketing, regional flavour, raw phone-camera feel.`;

export const state = () => { const D = db(); D.scriptAgent ||= { flows: {}, history: [] }; D.scriptAgent.flows ||= {}; D.scriptAgent.history ||= []; return D.scriptAgent; };
export const configOf = flowId => ({ on: false, time: '07:00', perDay: 5, ...(state().flows[flowId] || {}) });
export function setConfig(flowId, c) {
  if (!FL.getFlow(flowId)) throw new Error('channel not found');
  const cur = configOf(flowId), time = /^\d{1,2}:\d{2}$/.test(String(c.time || '')) ? c.time : cur.time;
  state().flows[flowId] = { ...cur, on: c.on === undefined ? cur.on : !!c.on, time, perDay: Math.max(1, Math.min(10, +c.perDay || cur.perDay)) };
  save(); return state().flows[flowId];
}

// ---------- the no-repeat memory ----------
const STOP = new Set('aur hai hain the and for with kar karo karna kya koi nahi bhi toh tha thi aap apna apne mein main hum yeh woh par pe se ko ka ki ke ek bas abhi phir jab tab ab sab'.split(' '));
const words = s => [...new Set(String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w)))];
const jaccard = (a, b) => { if (!a.length || !b.length) return 0; const B = new Set(b); let n = 0; for (const w of a) if (B.has(w)) n++; return n / (a.length + b.length - n); };
const pastOf = flowId => state().history.filter(h => h.flowId === flowId);
// too close to anything written before (or earlier in the same batch)?
function tooClose(s, past) {
  const t = words(s.title), p = words(s.premise), body = words(s.text);
  for (const h of past) {
    if (jaccard(t, h.t) > 0.5) return `title too close to "${h.title}"`;
    if (p.length > 3 && jaccard(p, h.p) > 0.45) return `premise too close to "${h.title}"`;
    if (jaccard(body, h.w) > 0.38) return `script too close to "${h.title}"`;
  }
  return '';
}
const remember = (flowId, s, extra = {}) => state().history.push({ flowId, at: Date.now(), title: s.title, premise: s.premise, format: s.format, area: s.area, t: words(s.title), p: words(s.premise), w: words(s.text).slice(0, 160), ...extra });

// least used first (ties in random order), counting the recent past most
function rotate(keys, used, n) {
  const score = k => used.reduce((a, u, i) => a + (u === k ? 1 + i / Math.max(1, used.length) : 0), 0);
  return keys.map(k => [k, score(k) + Math.random() * 0.01]).sort((a, b) => a[1] - b[1]).slice(0, n).map(x => x[0]);
}

function agentPrompt({ flow, n, formats, areas, past, kb, brandLine, day }) {
  const c = flow.channel, lang = flow.language || 'english';
  const memory = past.slice(-150).map(h => `- "${h.title}" [${h.format}] ${h.premise || ''}`).join('\n');
  return `You are the head writer of the YouTube / Instagram channel "${c.name}"${c.niche ? ` (${c.niche})` : ''}${c.audience ? `, audience: ${c.audience}` : ''}. Today is ${day}.
Write ${n} NEW, bold, funny, scroll-stopping Short scripts (35-50 seconds) for realistic AI actors. They must feel like reels people forward to friends, not like ads.

RESEARCH FIRST with WebSearch / WebFetch (several searches, quickly):
1. What is happening in India this week and the next two weeks that small shop owners, traders, distributors and chemists feel: festivals, wedding season, cricket, weather, GST or e-invoice deadlines and rule changes (official sources for any rule or date).
2. Which reel formats, memes and lines are trending in India right now (use a trend only if it fits; never name real people, shows, films or brands).
3. What billing / accounting app brands posted lately on YouTube and Instagram, so you do something they have NOT done.
${MARKET}

${kb ? `${KB.KB_RULES}\n"""\n${kb}\n"""\n` : 'PRODUCT FACTS: use only what is certain about the product (from its own website); no numbers, prices or offers you cannot verify.\n'}
ONE SCRIPT PER FORMAT, in this order (each script uses its own format):
${formats.map((f, i) => `${i + 1}. ${f}: ${FORMATS[f]}\n   Product area: ${areas[i]}`).join('\n')}

RULES:
- Crazy means a surprising premise, a strong character and a real laugh or gasp in the first 2 seconds, NOT lies. Every product claim is true (knowledge base / official site); no invented numbers, reviews, prices or offers; no "best", "#1", "guaranteed".
- Realistic AI actors: never make them news anchors, reporters, officials or any real kind of announcement ("breaking news", a government notice); the video model refuses that. Keep every character an ordinary person in an everyday place.
- Never name or mock a competitor; never use real people, celebrities, TV shows, films, songs or brand names other than "${c.name}".
- Language: ${lang}${lang !== 'english' ? ' (Latin script, the way people really talk: Hindi words with everyday English words)' : ''}. Simple shopkeeper words, no jargon.
- The first line is the hook, said by a character on camera, and works with the sound off (its key words go on screen).
- The product comes in only after the pain or the joke is set up (about 60-70% in), as the twist or the punchline. Show at most 2 features.
- End with ${brandLine ? `the brand line "${brandLine}"` : 'one short brand line'} and ONE call to action.
- 1-3 characters with short Indian first names (vary names, ages, cities and trades between scripts; not always "Sharma ji" or "Gupta ji"). A "${NARRATOR_NAME}" may say some lines.
- Lines said on camera are short (3-11 words); no line over 18 words. About 85-115 spoken words in all.
- Only spoken words in "lines": no stage directions, brackets or emojis. Put what we SEE in "scenes" instead.

NEVER REPEAT. These were already written for this channel (approved or not); each new script must differ from ALL of them in title, premise, setting and joke:
${memory || '(nothing yet)'}

Return ONLY a JSON array, one object per script, in the order of the formats:
[{"format": "<format key>", "area": "<product area>", "title": "<= 70 characters, curiosity-driven, in the channel's language", "premise": "one sentence: setting + the joke + the twist", "hook": "the first line", "why": "one sentence: the trend, moment or gap it uses", "cast": [{"name": "...", "role": "..."}], "scenes": "2-4 short sentences: what we see", "lines": [{"speaker": "<cast name or ${NARRATOR_NAME}>", "say": "..."}], "sources": ["https://... pages you used", "KB: <passage title>"]}]`;
}

const running = new Set();
// one day's batch for one channel -> an ideas run on the Ideas page
export async function runFor(flowId, { note = () => {}, n } = {}) {
  const flow = FL.getFlow(flowId); if (!flow) throw new Error('channel not found');
  if (running.has(flowId)) throw new Error('the script agent is already writing for this channel');
  const cfg = configOf(flowId), want = Math.max(1, Math.min(10, +n || cfg.perDay)), day = today();
  const past = pastOf(flowId);
  const formats = rotate(Object.keys(FORMATS), past.map(h => h.format), want);
  const areas = rotate(AREAS, past.map(h => h.area), want);
  const runs = (db().ideaRuns ||= []);
  const r = { id: id(), prompt: `Script agent: ${want} fresh scripts for ${day}`, agent: true, flowId, channel: flow.channel.name, format: 'short', n: want, status: 'researching', at: Date.now(), ideas: [] };
  runs.push(r); running.add(flowId); state().flows[flowId] = { ...cfg, lastDay: day }; save();
  note(`script agent: writing ${want} scripts for ${flow.channel.name} (${formats.join(', ')})`);
  try {
    let kb = '';
    if (flow.kb) try { kb = await KB.factsFor(areas.map(a => `${flow.channel.name} ${a}`), { max: 12000, maxQueries: want + 2, log: note }); } catch {}
    const brandLine = flow.brandLine || '';
    const ask = async (fmts, ars, extra = '') => extractJSON(await askClaude(agentPrompt({ flow, n: fmts.length, formats: fmts, areas: ars, past: pastOf(flowId), kb, brandLine, day }) + extra, { model: settings().claudeModel, timeoutMs: 25 * 60 * 1000, extraArgs: WEB_TOOLS }));
    const take = (list, out, dropped) => {
      for (const x of Array.isArray(list) ? list : []) {
        if (!x || !x.title || !Array.isArray(x.lines)) continue;
        const lines = x.lines.filter(l => l && String(l.say || '').trim()).map(l => `${String(l.speaker || NARRATOR_NAME).replace(/[:\r\n]+/g, ' ').trim().slice(0, 30) || NARRATOR_NAME}: ${String(l.say).replace(/\s+/g, ' ').trim()}`);
        if (lines.length < 4) continue;
        const s = { title: String(x.title).slice(0, 100), premise: String(x.premise || '').slice(0, 400), format: FORMATS[x.format] ? x.format : 'other', area: String(x.area || ''), text: lines.join('\n'), x };
        const why = tooClose(s, [...pastOf(flowId).map(h => h), ...out.map(o => ({ title: o.title, t: words(o.title), p: words(o.premise), w: words(o.text) }))]);
        if (why) { dropped.push(`${s.title} (${why})`); remember(flowId, s, { dropped: why }); continue; }
        out.push(s);
      }
    };
    const out = [], dropped = [];
    take(await ask(formats, areas), out, dropped);
    if (out.length < want) {   // one more try for the ones that came out too close to old scripts
      const left = rotate(Object.keys(FORMATS).filter(f => !out.some(o => o.format === f)), pastOf(flowId).map(h => h.format), want - out.length);
      const la = rotate(AREAS, pastOf(flowId).map(h => h.area), want - out.length);
      try { take(await ask(left, la, `\n\nThese came out too close to old scripts, so do something clearly different: ${dropped.join('; ')}`), out, dropped); } catch (e) { note('script agent: second try failed: ' + e.message); }
    }
    if (!out.length) throw new Error('every script came out too close to an old one' + (dropped.length ? ': ' + dropped.slice(0, 3).join('; ') : ''));
    for (const s of out) remember(flowId, s);
    r.ideas = out.map(s => ({ id: id(), title: s.title, format: 'short', type: 'character', hook: String(s.x.hook || ''), angle: `${FORMATS[s.format] ? s.format.replace(/_/g, ' ') + ': ' : ''}${s.premise}${s.x.scenes ? ' | We see: ' + String(s.x.scenes).slice(0, 600) : ''}`, why: String(s.x.why || ''), script: s.text, sources: (Array.isArray(s.x.sources) ? s.x.sources : []).filter(u => /^(https?:\/\/|KB:)/.test(u)).slice(0, 6), status: 'new' }));
    r.status = 'done'; r.doneAt = Date.now(); if (dropped.length) r.dropped = dropped.slice(0, 20);
    note(`script agent: ${r.ideas.length} new scripts for ${flow.channel.name} are on the Ideas page${dropped.length ? ` (${dropped.length} dropped as repeats)` : ''}`);
  } catch (e) { r.status = 'failed'; r.error = String(e.message || e).slice(0, 400); note('script agent: failed: ' + r.error.slice(0, 150)); }
  finally { running.delete(flowId); save(); }
  return r;
}

// the daily timer: each channel with the agent on gets one batch a day, at its time (or as soon as the studio is up after it)
export function start(note) {
  const tick = () => {
    const now = new Date(), mins = now.getHours() * 60 + now.getMinutes(), day = today();
    for (const [flowId, c] of Object.entries(state().flows)) {
      if (!c.on || c.lastDay === day || running.has(flowId) || !FL.getFlow(flowId)) continue;
      const [h, m] = String(c.time).split(':').map(Number);
      if (mins >= h * 60 + (m || 0)) runFor(flowId, { note }).catch(e => note('script agent: ' + e.message));
    }
  };
  setTimeout(tick, 90e3); setInterval(tick, 5 * 60e3);
}
