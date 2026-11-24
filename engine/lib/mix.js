// AutoTube Studio page for EVERY video (THEMES.md): each chapter is drawn by a Lemo Opuscar library theme, nothing else.
//   whiteboard     → Whiteboard Explainer (styles/whiteboard engine wb.js)
//   cel-anime-80s  → 80s Cel Anime (styles/cel-anime-80s modules + its CRT tape pass)
// Long videos are 1920x1080, Shorts 1080x1920. This file only picks the current chapter's theme and puts that theme's own
// subtitle style on top. Claude provides the content (narration, notes, formulas, diagrams, quizzes); the look is the library's.
window.HS_NO_AUTORUN = true;
const TL = window.TL, VERT = (TL.meta && TL.meta.format) === 'short', W = VERT ? 1080 : 1920, H = VERT ? 1920 : 1080;
const used = new Set((TL.chapters || []).map(c => c.style));
const WB = used.has('whiteboard') ? await import('./whiteboard.js') : null;
const AN = TL.shots.some(x => x.type === 'anime') ? await import('./anime.js') : null;
const EDM = TL.characters ? await import('./edit.js') : null;   // a character video's editor layer: transitions, B-roll cards, chips
// this video's directed scenes (lib/v2/director.js): written for this video with each theme's own tools
let SCN = { default: {}, subtitles: {} }; try { SCN = await import('./scenes.js'); } catch (err) { console.error('scenes.js: ' + err); }
const SCENES = SCN.default || {}, SUBS = SCN.subtitles || {}, sceneShots = TL.shots.filter(x => x.type === 'scene');
const IMGS = {}; await Promise.all([...new Set(sceneShots.map(x => x.img).filter(Boolean))].map(id => new Promise(res => { const im = new Image(); im.onload = () => { IMGS[id] = im; res(); }; im.onerror = () => { if (im.src.endsWith('.jpg')) im.src = 'img/' + id + '.png'; else res(); }; im.src = 'img/' + id + '.jpg'; })));
const mouthAt = t => { const m = (TL.mouth || []).find(x => t >= x[0] && t < x[1]); return m ? ({ A: 'closed', B: 'talk', C: 'talk', D: 'smileopen', E: 'oh', F: 'oh', G: 'talk', H: 'talk' })[m[2]] || null : null; };
const wb = WB ? await WB.build({ vertical: VERT, only: 'whiteboard' }) : null;
const an = AN ? await AN.build({ vertical: VERT }) : null;
await document.fonts.load('48px AD'); try { await document.fonts.load('700 60px "Barlow SC"'); } catch { }

const cv = document.getElementById('c'); cv.width = W; cv.height = H; const ctx = cv.getContext('2d');
const buf = new OffscreenCanvas(1920, 1080), bctx = buf.getContext('2d');
const styleAt = t => { const C = TL.chapters || []; const c = C.find(c => t >= c.t0 && t < c.t1) || C[C.length - 1]; return c ? c.style : 'whiteboard'; };
const subs = (TL.phrases || []).map(p => ({ t0: p.s - .05, t1: p.e + .25, text: p.w.map(w => w.w).join(' ') }));
for (let i = 0; i < subs.length - 1; i++) subs[i].t1 = Math.min(Math.max(subs[i].t1, subs[i].t0 + 1), subs[i + 1].t0 - .04);
const noSubs = new URLSearchParams(location.search).has('nosubs') || (TL.captionLook || {}).style === 'off';   // the editor can turn subtitles off

function wrap2(text, maxW) {
  if (ctx.measureText(text).width <= maxW) return [text];
  const ws = text.split(' '); let best = 1, bd = 1e9;
  for (let i = 1; i < ws.length; i++) { const d = Math.abs(ctx.measureText(ws.slice(0, i).join(' ')).width - ctx.measureText(ws.slice(i).join(' ')).width); if (d < bd) { bd = d; best = i; } }
  return [ws.slice(0, best).join(' '), ws.slice(best).join(' ')];
}
// Whiteboard Explainer's subtitle plate (cream plate, Architects Daughter, orange tick), sized for the format
function plate(t) {
  const s = subs.find(s => t >= s.t0 && t < s.t1); if (!s) return;
  const fs = VERT ? 64 : 44, lh = VERT ? 72 : 52, cy = VERT ? 1660 : 1038;
  const a = Math.min(1, (t - s.t0) / .12, (s.t1 - t) / .12); ctx.save(); ctx.font = `${fs}px AD`;
  const rows = wrap2(s.text, VERT ? 940 : 1250), w = Math.max(...rows.map(r => ctx.measureText(r).width)) + 64, h = fs + 28 + (rows.length - 1) * lh, y0 = cy - h;
  ctx.globalAlpha = a * .92; ctx.fillStyle = '#fdfcf8'; ctx.shadowColor = 'rgba(30,30,40,.18)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4;
  ctx.beginPath(); ctx.roundRect(W / 2 - w / 2, y0, w, h, 14); ctx.fill(); ctx.shadowColor = 'transparent'; ctx.globalAlpha = a;
  ctx.fillStyle = '#d97757'; ctx.fillRect(W / 2 - w / 2 + 22, y0 + h - 12, 36, 4);
  ctx.fillStyle = '#23262c'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; rows.forEach((r, i) => ctx.fillText(r, W / 2, y0 + (fs + 28) / 2 + i * lh)); ctx.restore();
}
// 80s Cel Anime's subtitle style (STYLE.md §4): semi-condensed sans, cream-yellow, thick dark outline, soft shadow, ~96 px up
function tapeSub(t) {
  const s = subs.find(s => t >= s.t0 && t < s.t1); if (!s) return;
  const fs = VERT ? 76 : 54, lh = VERT ? 86 : 64, base = VERT ? 1660 : H - 96;
  ctx.save(); ctx.font = `700 ${fs}px "Barlow SC"`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
  const rows = wrap2(s.text, VERT ? 960 : 1500);
  rows.forEach((r, i) => { const y = base - (rows.length - 1 - i) * lh; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 10; ctx.strokeStyle = '#140a24'; ctx.lineWidth = fs * .16; ctx.strokeText(r, W / 2, y); ctx.shadowColor = 'transparent'; ctx.fillStyle = '#fff3b0'; ctx.fillText(r, W / 2, y); });
  ctx.restore();
}
function sceneAt(t) { let i = -1; for (let k = 0; k < sceneShots.length; k++) if (sceneShots[k].t <= t) i = k; if (i < 0) return null; const s = sceneShots[i], nx = TL.shots.find(x => x.t > s.t); return { s, i, end: nx ? nx.t : TL.dur }; }
// a character video's on-camera lines (lib/character/clips.js planCuts), cut like an editor would: each clip shows from
// c.show until c.hold (the next shot is in) or its end; c.zoom / c.x frame it wide or closer on the speaker; c.cut is how
// it comes in (punch | whip | flash | cut, drawn by edit.js) over the clip before it (c.from 'clip') or the app screen
// before it ('screen'); c.out zooms through into the app screens that follow.
const CE = TL.characterEdit || {}, CLIPS = TL.characters || [], FRAMES = new Map(), TRS = EDM ? Object.fromEntries(Object.entries(EDM.TRANSITION_SECONDS).map(([k, v]) => [k, v * (CE.speed || 1)])) : {};   // × the owner's transition length
const BROLL = (TL.edits || {}).broll || [], CHIPS = (TL.edits || {}).chips || [];
async function frameAt(clip, t) {
  const n = Math.max(1, Math.min(clip.frames, 1 + Math.floor((t - clip.t0) * clip.fps))), src = `${clip.dir}/f${String(n).padStart(5, '0')}.jpg`;
  let frame = FRAMES.get(src);
  if (!frame) { frame = new Image(); frame.src = src; try { await frame.decode(); } catch { } FRAMES.set(src, frame); if (FRAMES.size > 60) FRAMES.delete(FRAMES.keys().next().value); }
  return frame;
}
async function characterAt(t) {
  const k = CLIPS.findLastIndex(c => t >= (c.show ?? c.t0) && t < (c.hold ?? c.t1)); if (k < 0) return null;
  const clip = CLIPS[k], d = TRS[clip.cut] || 0, live = { clip, frame: await frameAt(clip, t) };
  if (d && t < clip.show + d && (clip.from === 'screen' || (clip.from === 'clip' && CLIPS[k - 1]))) {
    live.p = (t - clip.show) / d;
    if (clip.from === 'clip') { const pv = CLIPS[k - 1]; live.out = { clip: pv, frame: await frameAt(pv, t) }; }
  }
  return live;
}
function drawCover(im, g = ctx) { const r = Math.max(W / im.naturalWidth, H / im.naturalHeight), w = im.naturalWidth * r, h = im.naturalHeight * r; g.drawImage(im, (W - w) / 2, (H - h) / 2, w, h); }
// character videos (TL.characters): word-by-word captions on every shot. 2-3 big words at a time; the word being said is
// yellow and pops a little larger. Timing comes from the caption words (TL.phrases).
// The editor's caption look (TL.captionLook): style word | phrase (no highlight) | off, position low | middle | high, size m | l | xl
const CHARACTER_VIDEO = !!TL.characters;
const LOOK = TL.captionLook || {};
const ED = EDM ? EDM.makeEditor({ ctx, W, H, VERT, colors: (TL.characterEdit || {}).colors }) : null;
const CAPTION_Y = { low: .78, middle: .6, high: .22 }, CAPTION_SIZE = { m: 1, l: 1.2, xl: 1.4 };
// the owner's subtitle options (lib/v2/plan.js CAPTION_LOOK): word colour, text colour, font, outline, box, case, animation
const CAP_COLOR = { yellow: '#FFD400', green: '#3DDC84', cyan: '#2EE6FF', pink: '#FF4FA3', orange: '#FF8A1F', red: '#FF3B3B', white: '#FFFFFF' };
const CAP_TEXT = { white: '#FFFFFF', yellow: '#FFE45C', black: '#111111' };
const CAP_FONT = { barlow: s => `800 ${s}px "Barlow SC", Inter, sans-serif`, kanit: s => `italic 900 ${s}px Kanit, "Barlow SC", sans-serif`, dela: s => `400 ${s * .86}px "Dela Gothic One", "Barlow SC", sans-serif`, hand: s => `400 ${s}px AD, "Barlow SC", sans-serif` };
if (CHARACTER_VIDEO && LOOK.font && LOOK.font !== 'barlow') { try { await document.fonts.load(CAP_FONT[LOOK.font](60)); } catch { } }
function wordCaption(t) {
  const P = TL.phrases || [], i = P.findIndex((p, k) => t >= p.s - .05 && t < (P[k + 1] ? Math.min(P[k + 1].s - .02, p.e + .4) : p.e + .4)); if (i < 0) return;
  const up = LOOK.case !== 'normal', words = P[i].w.map(w => ({ ...w, text: up ? String(w.w).toUpperCase() : String(w.w) }));
  const base = LOOK.position && CAPTION_Y[LOOK.position] ? H * CAPTION_Y[LOOK.position] : (VERT ? 1500 : H - 130), highlight = LOOK.style !== 'phrase';
  const font = CAP_FONT[LOOK.font] || CAP_FONT.barlow, hi = CAP_COLOR[LOOK.color] || CAP_COLOR.yellow, ink = CAP_TEXT[LOOK.text] || CAP_TEXT.white;
  const line = { none: 0, thin: .1, thick: .2 }[LOOK.outline] ?? .2, anim = LOOK.anim || 'pop', edge = ink === CAP_TEXT.black ? '#fff' : '#000';
  // the space between words leaves room for the said word to pop without touching its neighbours; a phrase wider than the
  // screen is drawn smaller
  const measure = size => { ctx.font = font(size); const w = words.map(x => ctx.measureText(x.text).width), gap = size * .35 + (highlight ? Math.max(...w) * .08 : 0); return { w, gap, total: w.reduce((a, b) => a + b, 0) + gap * (words.length - 1) }; };
  ctx.save(); ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
  let fs = (VERT ? 84 : 62) * (CAPTION_SIZE[LOOK.size] || 1), m = measure(fs);
  if (m.total > W * .9) { fs *= W * .9 / m.total; m = measure(fs); }
  const widths = m.w, gap = m.gap, total = m.total;
  if (LOOK.box === 'dark' || LOOK.box === 'light') {   // a rounded box behind the phrase
    const px = fs * .4; ctx.fillStyle = LOOK.box === 'dark' ? 'rgba(0,0,0,.62)' : 'rgba(255,255,255,.9)';
    ctx.beginPath(); ctx.roundRect(W / 2 - total / 2 - px, base - fs * 1.0, total + px * 2, fs * 1.32, fs * .28); ctx.fill();
  }
  let x = W / 2 - total / 2;
  words.forEach((w, k) => {
    const on = highlight && t >= w.s - .03 && t < w.e + .05, q = Math.min(1, (t - w.s + .03) / .18), cx = x + widths[k] / 2;
    const pop = !on || anim === 'none' ? 1 : anim === 'bounce' ? 1 + .18 * Math.sin(q * Math.PI) : 1 + .14 * Math.min(1, (t - w.s + .03) / .08), lift = on && anim === 'bounce' ? -fs * .14 * Math.sin(q * Math.PI) : 0;
    ctx.save(); ctx.translate(cx, base + lift); ctx.scale(pop, pop); ctx.textAlign = 'center'; ctx.font = font(fs);
    if (line) { ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 14; ctx.strokeStyle = edge; ctx.lineWidth = fs * line; ctx.strokeText(w.text, 0, 0); }
    ctx.shadowColor = 'transparent'; ctx.fillStyle = on ? hi : ink; ctx.fillText(w.text, 0, 0); ctx.restore();
    x += widths[k] + gap;
  });
  ctx.restore();
}
// the owner's logo (plan.logo): where (corner or centre, top or bottom), how big, how see-through, when, on a pill or not
const LOGO_CFG = TL.logo && TL.logo.src ? TL.logo : null;
const LOGO = LOGO_CFG ? await new Promise(r => { const im = new Image(); im.onload = () => r(im); im.onerror = () => r(null); im.src = LOGO_CFG.src; }) : null;
function drawLogo(t, onClip) {
  if (!LOGO || !LOGO.naturalWidth) return; const c = LOGO_CFG, when = c.when || 'all', end = (TL.dur || 0) - 4;
  if ((when === 'start' && t > 3.5) || (when === 'end' && t < end) || (when === 'screens' && onClip) || (when === 'clips' && !onClip)) return;
  const fade = when === 'start' ? Math.min(1, (3.5 - t) / .4) : when === 'end' ? Math.min(1, (t - end) / .4) : 1;
  const w = W * Math.min(.45, Math.max(.06, +c.size || .16)), h = w * LOGO.naturalHeight / LOGO.naturalWidth, mg = W * (c.margin ?? .04), pos = c.pos || 'tr';
  const x = pos.endsWith('l') ? mg : pos.endsWith('r') ? W - mg - w : (W - w) / 2, y = pos.startsWith('t') ? mg + (VERT ? H * .02 : 0) : H - mg - h - (VERT ? H * .05 : 0);
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = Math.max(.1, Math.min(1, +c.opacity || 1)) * Math.max(0, fade);
  if (c.bg === 'light' || c.bg === 'dark') { const p = Math.min(w, h) * .22; ctx.fillStyle = c.bg === 'light' ? 'rgba(255,255,255,.92)' : 'rgba(0,0,0,.55)'; ctx.beginPath(); ctx.roundRect(x - p, y - p, w + 2 * p, h + 2 * p, Math.min(w, h) * .3 + p); ctx.fill(); }
  ctx.drawImage(LOGO, x, y, w, h); ctx.restore();
}
// a character's clip, cover-filled, framed wide or closer on the speaker (c.zoom around c.x), with a quick punch-in on the
// line's key word (held to the end of the line)
function drawClip(c, im, t, g = ctx) {
  const z = (c.zoom || 1) * (c.punch == null || t < c.punch ? 1 : 1 + .1 * Math.min(1, (t - c.punch) / .12)), fx = W * (c.zoom > 1 ? c.x ?? .5 : .5);
  g.save(); g.translate(fx, H * .42); g.scale(z, z); g.translate(-fx, -H * .42); drawCover(im, g); g.restore();
}
// one directed app screen (lib/v2/director.js) at time t, into g
function drawScene(t, g = ctx) {
  const a = sceneAt(t), fn = a && SCENES['s' + a.i];
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  if (fn) { g.save(); fn({ t, lt: t - a.s.t, d: a.end - a.s.t, u: (t - a.s.t) / Math.max(.01, a.end - a.s.t), g, W, H, VERT, shot: a.s, img: id => IMGS[id] || null, mouthAt }); g.restore(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'; }
}
// the last moment of the app screen just before time t (what a clip coming back from the screens leaves)
const screenEnd = t => { const a = sceneAt(t - .02); return a ? Math.min(t, a.end) - 1 / 30 : t; };
function drawLive(live, t) {
  const c = live.clip, base = g => drawClip(c, live.frame, t, g), b = BROLL.find(e => e.line === c.line && t >= e.t0 && t < e.t1);
  if (b && ED) { ED.broll(b, t, base); return; }   // a graphic card cuts away from the speaker; the voice goes on
  if (live.p != null && ED) ED.transition(c.cut, live.p, live.out ? g => drawClip(live.out.clip, live.out.frame, t, g) : g => drawScene(screenEnd(c.show), g), base, c.way || 1);
  else base(ctx);
  if (ED) ED.chips(CHIPS.filter(e => e.line === c.line), t, 1 - (c.x ?? .5));   // chips pop on the side away from the speaker
}
function subtitle(t, st) { const sub = SUBS[st], cue = subs.find(c => t >= c.t0 && t < c.t1); if (sub && cue && !noSubs) { ctx.save(); sub(ctx, cue, { t, W, H, VERT }); ctx.restore(); } }
async function render(t) {
  const st = styleAt(t), live = await characterAt(t);
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
  if (live) { await drawLive(live, t); if (!noSubs) wordCaption(t); drawLogo(t, true); return; }
  const cur = TL.shots.filter(x => x.t <= t).pop();
  if (cur && cur.type === 'scene') {
    // a clip that leads into the app screens zooms through into them (clips.js planCuts: c.out)
    const oc = ED && CLIPS.find(c => c.out && t >= c.out.t && t < c.out.t + (TRS[c.out.kind] || 0));
    if (oc) { const fr = await frameAt(oc, t); ED.transition(oc.out.kind, (t - oc.out.t) / TRS[oc.out.kind], g => drawClip(oc, fr, t, g), g => drawScene(t, g), 1); }
    else drawScene(t);
    if (CHARACTER_VIDEO) { if (!noSubs) wordCaption(t); } else subtitle(t, st);
  }
  else if (st === 'cel-anime-80s' && an) { ctx.drawImage(an.render(t), 0, 0); if (!noSubs) tapeSub(t); }
  else if (wb) {
    if (VERT) { wb.render(bctx, t); ctx.setTransform(0, 1, -1, 0, 1080, 0); ctx.drawImage(buf, 0, 0); ctx.setTransform(1, 0, 0, 1, 0, 0); if (!noSubs) plate(t); }
    else wb.render(ctx, t);   // landscape: the whiteboard draws its own subtitle plate
  }
  // the era's impact grammar on each cut into the anime tape: a 3-frame white flash
  const c = (TL.chapters || []).find(c => c.style === 'cel-anime-80s' && t >= c.t0 && t < c.t0 + 3 / 30);
  if (c && c.t0 > .2) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fillRect(0, 0, W, H); }
  drawLogo(t, false);
}
window.DUR = TL.dur; window.EV = wb ? wb.ev.filter(e => styleAt(e.t) === 'whiteboard') : [];
window.render = render;
window.READY = true;
