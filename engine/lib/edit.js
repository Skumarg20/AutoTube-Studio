// AutoTube Studio editor layer for character videos (drawn by engine/lib/mix.js). Everything is a function of t.
//   transition(kind, p, drawOut, drawIn, dir): the move from one shot to the next (TRANSITIONS below: what each one is)
//   broll(e, t, drawBase): a graphic B-roll card that cuts away from the speaker while the voice goes on (stat, icon,
//       list, compare), over a blurred, darkened copy of the shot so the place stays felt
//   chips(list, t, side): small graphic chips that pop on the picture beside the speaker (chip, counter)
// Look: flat white cards and pills, dark ink, one yellow accent, Barlow Semi Condensed. No gradient, chrome or glow
// title words (the owner's rule): words only live inside a card.
// every transition the editor can use: seconds, and what it looks like. lib/character/clips.js picks one for each cut
// (or takes the one Claude's editor or the owner chose for that line).
export const TRANSITIONS = {
  punch:      { s: .24, look: 'the new shot settles in from slightly closer with a soft blur (next speaker, same place)' },
  zoombounce: { s: .42, look: 'the new shot zooms in from far, overshoots a little and bounces into place' },
  whip:       { s: .34, look: 'fast camera whip pan with motion blur' },
  pan:        { s: .5,  look: 'smooth camera pan around: the old shot slides away, the new one slides in, with depth' },
  zoom:       { s: .38, look: 'zoom-through: pushes into the old shot, the new one lands from bigger, with blur' },
  blur:       { s: .42, look: 'the old shot melts into blur, the new one comes sharp out of the blur' },
  dissolve:   { s: .4,  look: 'soft cross-dissolve' },
  fade:       { s: .5,  look: 'dip to black: fade out, fade in' },
  flash:      { s: .45, look: 'warm light-leak dissolve' },
  blink:      { s: .36, look: 'an eye blink: dark eyelids close over the old shot and open on the new one' },
  lightwipe:  { s: .45, look: 'a bright band of light sweeps across and wipes the new shot in' },
};
export const TRANSITION_SECONDS = Object.fromEntries([...Object.entries(TRANSITIONS).map(([k, v]) => [k, v.s]), ['cut', 0]]);
export const ICON_NAMES = ['bill', 'chat', 'seen', 'clock', 'calendar', 'rupee', 'check', 'cross', 'alert', 'bell', 'phone', 'chart-up', 'chart-down', 'send', 'shop', 'user', 'cash', 'lock', 'mail', 'star'];

export function makeEditor({ ctx, W, H, VERT, colors = {} }) {
  const U = Math.min(W, H) / 1080, FONT = '"Barlow SC", "Noto Sans", sans-serif';
  const INK = colors.ink || '#15171c', CARD = colors.card || '#ffffff', ACCENT = colors.accent || '#ffd400', GOOD = '#1fa855', BAD = '#e5383b', MUTED = '#6b7079';
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x)), eIO = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  const eOut = x => 1 - Math.pow(1 - clamp(x), 3), eBack = x => { x = clamp(x); const c = 1.7; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
  const bufA = new OffscreenCanvas(W, H), A = bufA.getContext('2d'), bufB = new OffscreenCanvas(W, H), B = bufB.getContext('2d');
  const into = (g, draw) => { g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.filter = 'none'; g.globalCompositeOperation = 'source-over'; g.fillStyle = '#000'; g.fillRect(0, 0, W, H); draw(g); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.filter = 'none'; };

  // ---------- transitions ----------
  function transition(kind, p, drawOut, drawIn, dir = 1) {
    p = clamp(p); const q = eIO(p), g = ctx;
    if (kind === 'punch') {   // only the new shot moves: in from 7% closer with a little blur (no double image)
      into(B, drawIn);
      const z = 1 + .07 * (1 - eOut(p)); g.save(); g.filter = `blur(${(1 - eOut(p)) * 6 * U}px)`;
      g.translate(W / 2, H * .45); g.scale(z, z); g.translate(-W / 2, -H * .45); g.drawImage(bufB, 0, 0); g.restore(); return;
    }
    if (kind === 'zoombounce') {   // the new shot pops in from 80% with an overshoot, over the old one
      into(A, drawOut); into(B, drawIn); g.drawImage(bufA, 0, 0);
      const z = .8 + .2 * eBack(p), b = (1 - eOut(p)) * 8 * U; g.save(); g.globalAlpha = clamp(p / .25); g.filter = `blur(${b}px)`;
      g.translate(W / 2, H * .45); g.scale(z, z); g.translate(-W / 2, -H * .45); g.drawImage(bufB, 0, 0); g.restore(); return;
    }
    into(A, drawOut); into(B, drawIn); g.save();
    if (kind === 'whip') {   // both shots slide together, smeared along the move; strongest blur at the middle
      const off = W * q * dir, blur = Math.sin(p * Math.PI);
      const smear = (im, x0) => { const n = 6; for (let k = n; k >= 0; k--) { g.globalAlpha = k ? .16 * blur : 1; g.drawImage(im, x0 - dir * k * 26 * U * blur, 0); } };
      g.filter = `blur(${blur * 3 * U}px)`; smear(bufA, -off); smear(bufB, dir * W - off);
    } else if (kind === 'pan') {   // a camera move: the old shot drifts away smaller and darker, the new one slides over it
      const zo = 1 - .12 * q, xo = -dir * W * .35 * q;
      g.save(); g.translate(W / 2 + xo, H / 2); g.scale(zo, zo); g.filter = `brightness(${1 - .45 * q}) blur(${Math.sin(p * Math.PI) * 4 * U}px)`; g.drawImage(bufA, -W / 2, -H / 2); g.restore();
      g.save(); g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 50 * U; g.translate(dir * W * (1 - q), 0); g.drawImage(bufB, 0, 0); g.restore();
    } else if (kind === 'zoom') {   // push into the old shot, the new one lands from 25% bigger
      const zo = 1 + .9 * eIO(clamp(p / .6)), zi = 1.25 - .25 * eOut(clamp((p - .3) / .7)), b = Math.sin(p * Math.PI) * 14 * U;
      g.filter = `blur(${b}px)`; g.translate(W / 2, H / 2); g.save(); g.scale(zo, zo); g.drawImage(bufA, -W / 2, -H / 2); g.restore();
      g.globalAlpha = clamp((p - .25) / .35); g.scale(zi, zi); g.drawImage(bufB, -W / 2, -H / 2);
    } else if (kind === 'blur') {   // blur up the old shot, cross over at the blurriest point, sharpen the new one
      const b = Math.sin(p * Math.PI) * 26 * U; g.filter = `blur(${b}px)`; g.drawImage(bufA, 0, 0); g.globalAlpha = clamp((p - .3) / .4); g.drawImage(bufB, 0, 0);
    } else if (kind === 'fade') {   // dip to black
      g.globalAlpha = p < .5 ? 1 - eIO(p * 2) : eIO(p * 2 - 1); g.fillStyle = '#000'; g.save(); g.globalAlpha = 1; g.fillRect(0, 0, W, H); g.restore();
      g.drawImage(p < .5 ? bufA : bufB, 0, 0);
    } else if (kind === 'blink') {   // eyelids: two dark curved lids close to the middle, open on the new shot
      g.drawImage(p < .5 ? bufA : bufB, 0, 0);
      const c = p < .5 ? eIO(p * 2) : 1 - eIO(p * 2 - 1), h = H * .52 * c, bulge = H * .06 * c;
      g.fillStyle = '#060608'; g.filter = `blur(${10 * U}px)`;
      g.beginPath(); g.moveTo(-20, -20); g.lineTo(W + 20, -20); g.lineTo(W + 20, h - bulge); g.quadraticCurveTo(W / 2, h + bulge, -20, h - bulge); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(-20, H + 20); g.lineTo(W + 20, H + 20); g.lineTo(W + 20, H - h + bulge); g.quadraticCurveTo(W / 2, H - h - bulge, -20, H - h + bulge); g.closePath(); g.fill();
    } else if (kind === 'lightwipe') {   // a soft bright band sweeps diagonally; behind it the new shot
      const ang = -.35, span = Math.hypot(W, H), pos = -span * .6 + span * 1.2 * (1 - Math.cos(Math.PI * p)) / 2;
      g.drawImage(bufA, 0, 0); g.save(); g.translate(W / 2, H / 2); g.rotate(ang);
      g.beginPath(); g.rect(-span, -span, span + pos, span * 2); g.clip(); g.rotate(-ang); g.translate(-W / 2, -H / 2); g.drawImage(bufB, 0, 0); g.restore();
      g.save(); g.translate(W / 2, H / 2); g.rotate(ang); const bw = W * .32, gr = g.createLinearGradient(pos - bw, 0, pos + bw, 0);
      gr.addColorStop(0, 'rgba(255,248,230,0)'); gr.addColorStop(.5, `rgba(255,250,235,${.95 * Math.sin(p * Math.PI)})`); gr.addColorStop(1, 'rgba(255,248,230,0)');
      g.globalCompositeOperation = 'screen'; g.fillStyle = gr; g.fillRect(pos - bw, -span, bw * 2, span * 2); g.restore();
    } else if (kind === 'flash') {   // cross-fade under a warm light leak that sweeps across
      g.drawImage(bufA, 0, 0); g.globalAlpha = q; g.drawImage(bufB, 0, 0); g.globalAlpha = 1;
      const s = Math.sin(p * Math.PI), cx = W * (-.2 + 1.4 * p), gr = g.createRadialGradient(cx, H * .35, 0, cx, H * .35, Math.max(W, H) * .8);
      gr.addColorStop(0, `rgba(255,236,190,${.85 * s})`); gr.addColorStop(.45, `rgba(255,170,90,${.45 * s})`); gr.addColorStop(1, 'rgba(255,120,60,0)');
      g.globalCompositeOperation = 'screen'; g.fillStyle = gr; g.fillRect(0, 0, W, H);
    } else { g.drawImage(bufA, 0, 0); g.globalAlpha = q; g.drawImage(bufB, 0, 0); }   // dissolve
    g.restore();
  }

  // ---------- icons: flat, drawn in a size x size box centred on (x, y) ----------
  function icon(name, x, y, size, col = INK) {
    const g = ctx, s = size / 100; g.save(); g.translate(x, y); g.scale(s, s); g.translate(-50, -50);
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 8; g.lineCap = 'round'; g.lineJoin = 'round';
    const P = d => g.stroke(new Path2D(d)), F = d => g.fill(new Path2D(d));
    const txt = (t, xx, yy, fs) => { g.font = `800 ${fs}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, xx, yy); };
    switch (name) {
      case 'bill': P('M24 10 H64 L80 26 V90 H24 Z M64 10 V26 H80'); P('M36 46 H68 M36 60 H68 M36 74 H56'); break;
      case 'chat': P('M14 22 Q14 12 24 12 H76 Q86 12 86 22 V58 Q86 68 76 68 H42 L24 84 V68 Q14 68 14 58 Z'); break;
      case 'seen': g.strokeStyle = '#2b8be6'; P('M8 54 L26 72 L58 34 M40 66 L46 72 L90 26'); break;
      case 'clock': P('M50 10 A40 40 0 1 1 49.9 10 Z'); P('M50 28 V52 L66 62'); break;
      case 'calendar': P('M14 22 H86 V88 H14 Z M14 40 H86 M32 10 V30 M68 10 V30'); F('M28 52 h12 v10 h-12z M46 52 h12 v10 h-12z M64 52 h10 v10 h-10z M28 70 h12 v10 h-12z'); break;
      case 'rupee': txt('₹', 50, 54, 92); break;
      case 'check': g.strokeStyle = col === INK ? GOOD : col; g.lineWidth = 12; P('M16 52 L40 76 L86 24'); break;
      case 'cross': g.strokeStyle = col === INK ? BAD : col; g.lineWidth = 12; P('M22 22 L78 78 M78 22 L22 78'); break;
      case 'alert': P('M50 10 L92 86 H8 Z'); g.lineWidth = 10; P('M50 38 V60'); F('M44 70 h12 v10 h-12z'); break;
      case 'bell': P('M24 70 Q28 64 28 46 Q28 22 50 20 Q72 22 72 46 Q72 64 76 70 Z M40 80 Q50 92 60 80 M50 12 V20'); break;
      case 'phone': P('M30 6 H70 Q78 6 78 14 V86 Q78 94 70 94 H30 Q22 94 22 86 V14 Q22 6 30 6 Z M42 82 H58'); break;
      case 'chart-up': P('M12 88 H90 M12 88 V12'); g.strokeStyle = col === INK ? GOOD : col; P('M22 72 L42 52 L56 62 L84 28 M66 28 H84 V46'); break;
      case 'chart-down': P('M12 88 H90 M12 88 V12'); g.strokeStyle = col === INK ? BAD : col; P('M22 30 L42 50 L56 40 L84 72 M66 72 H84 V54'); break;
      case 'send': P('M10 46 L90 12 L64 88 L48 56 Z M48 56 L90 12'); break;
      case 'shop': P('M12 38 L20 14 H80 L88 38 Z M18 38 V88 H82 V38 M40 88 V60 H60 V88'); break;
      case 'user': P('M50 12 A18 18 0 1 1 49.9 12 Z M16 90 Q16 58 50 58 Q84 58 84 90'); break;
      case 'cash': P('M8 26 H92 V74 H8 Z M50 38 A12 12 0 1 1 49.9 38 Z M20 38 V62 M80 38 V62'); break;
      case 'lock': P('M20 44 H80 V90 H20 Z M32 44 V30 Q32 12 50 12 Q68 12 68 30 V44 M50 60 V74'); break;
      case 'mail': P('M10 22 H90 V78 H10 Z M10 22 L50 54 L90 22'); break;
      case 'star': F('M50 8 L61 38 L94 38 L67 58 L77 90 L50 70 L23 90 L33 58 L6 38 L39 38 Z'); break;
      default: P('M50 10 A40 40 0 1 1 49.9 10 Z');
    }
    g.restore();
  }

  const fit = (text, maxW, size, weight = 800) => { let fs = size; ctx.font = `${weight} ${fs}px ${FONT}`; const w = ctx.measureText(text).width; if (w > maxW) { fs *= maxW / w; ctx.font = `${weight} ${fs}px ${FONT}`; } return fs; };
  const label = (text, x, y, size, col = INK, maxW = W * .7, weight = 800) => { ctx.save(); fit(String(text), maxW, size, weight); ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(text), x, y); ctx.restore(); };
  const card = (x, y, w, h, r = 36 * U) => { ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 40 * U; ctx.shadowOffsetY = 12 * U; ctx.fillStyle = CARD; ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, r); ctx.fill(); ctx.restore(); };
  // a number with its prefix/suffix ("₹45,000", "3 HAFTE"); a word suffix gets its space back
  const money = (v, e) => { const sf = String(e.suffix || ''); return `${e.prefix || ''}${Math.round(v).toLocaleString('en-IN')}${/^[a-z]/i.test(sf) ? ' ' : ''}${sf}`.toUpperCase(); };
  const counts = v => v >= 20;   // big numbers count up; small ones (3 hafte) just land
  const statIcon = e => e.icon || (/^\s*(₹|rs)/i.test(e.prefix || '') ? 'rupee' : /din|day|hafte|week|mahin|month|saal|year/i.test(e.suffix || '') ? 'calendar' : /%/.test(e.suffix || '') ? 'chart-up' : null);

  // ---------- B-roll cards ----------
  function broll(e, t, drawBase) {
    const lt = t - e.t0, a = Math.min(eOut(lt / .22), eOut((e.t1 - t) / .2)), pop = eBack(lt / .32), g = ctx;
    into(A, drawBase);   // the shot behind, blurred and darkened: the cut-away still feels like the same moment
    g.save(); g.filter = `blur(${28 * U * a}px) brightness(${1 - .5 * a})`; const z = 1 + .08 * a; g.translate(W / 2, H / 2); g.scale(z, z); g.drawImage(bufA, -W / 2, -H / 2); g.restore();
    const cw = W * (VERT ? .84 : .5), ch = VERT ? H * .36 : H * .62, cx = W / 2, cy = VERT ? H * .4 : H * .47, out = clamp((e.t1 - t) / .2);
    g.save(); g.globalAlpha = out; g.translate(cx, cy); const s = Math.max(.01, pop) * (.96 + .04 * out); g.scale(s, s); g.translate(-cx, -cy);
    card(cx, cy, cw, ch);
    const top = cy - ch / 2, k = lt;
    if (e.kind === 'stat') {
      const v = counts(e.value || 0) ? (e.value || 0) * eOut(k / .7) : e.value || 0, ic = statIcon(e);
      if (ic) icon(ic, cx, top + ch * .2, ch * .2, INK);
      label(money(v, e), cx, top + ch * (ic ? .5 : .42), ch * .26, INK, cw * .86, 900);
      ctx.fillStyle = ACCENT; ctx.fillRect(cx - cw * .12, top + ch * .66, cw * .24 * eOut(k / .5), 8 * U);
      if (e.label) label(String(e.label).toUpperCase(), cx, top + ch * .8, ch * .1, MUTED, cw * .86);
    } else if (e.kind === 'icon') {
      const wob = Math.sin(k * 9) * Math.exp(-k * 3) * .12; g.save(); g.translate(cx, top + ch * .38); g.rotate(wob); icon(e.icon || 'star', 0, 0, ch * .38 * eBack(k / .35), INK); g.restore();
      if (e.label) label(String(e.label).toUpperCase(), cx, top + ch * .74, ch * .13, INK, cw * .86, 900);
      if (e.sub) label(e.sub, cx, top + ch * .88, ch * .075, MUTED, cw * .86, 600);
    } else if (e.kind === 'list') {
      const items = (e.items || []).slice(0, 3), n = items.length || 1, step = (Math.max(.6, (e.t1 - e.t0) - .5)) / n;
      items.forEach(([text, mark], i) => {
        const y = top + ch * (.22 + .56 * (n === 1 ? .5 : i / (n - 1))), p = clamp((k - .15 - i * step) / .25); if (p <= 0) return;
        g.save(); g.globalAlpha = p; g.translate((1 - eOut(p)) * 40 * U, 0);
        icon(mark === 'cross' ? 'cross' : 'check', cx - cw * .34, y, ch * .13); ctx.textAlign = 'left';
        fit(String(text).toUpperCase(), cw * .62, ch * .11, 800); ctx.fillStyle = INK; ctx.textBaseline = 'middle'; ctx.fillText(String(text).toUpperCase(), cx - cw * .24, y); g.restore();
      });
    } else if (e.kind === 'compare') {
      const [la, va] = e.a || ['', 0], [lb, vb] = e.b || ['', 0], mx = Math.max(+va || 0, +vb || 0, 1), bw = cw * .22, base = top + ch * .78, hmax = ch * .5;
      [[la, +va || 0, cx - cw * .2, MUTED, 0], [lb, +vb || 0, cx + cw * .2, e.good === 'a' ? BAD : GOOD, .25]].forEach(([l, v, x, col, d]) => {
        const p = eOut((k - d) / .6), h = hmax * v / mx * p; ctx.fillStyle = col; ctx.beginPath(); ctx.roundRect(x - bw / 2, base - h, bw, h, 12 * U); ctx.fill();
        label(money(v * p, e), x, base - h - ch * .07, ch * .09, INK, bw * 1.6, 900); label(String(l).toUpperCase(), x, base + ch * .09, ch * .075, MUTED, cw * .4);
      });
    }
    g.restore();
  }

  // ---------- chips on the picture ----------
  function chips(list, t, side) {
    const live = list.filter(e => t >= e.t && t < e.t1); if (!live.length) return;
    const g = ctx, size = (VERT ? 92 : 70) * U, x0 = side < .5 ? W * .06 : W * .94;
    live.forEach((e, i) => {
      const lt = t - e.t, a = Math.min(clamp(lt / .12), clamp((e.t1 - t) / .2)), s = eBack(lt / .3), bob = Math.sin(lt * 2.4) * 4 * U;
      const text = e.k === 'counter' ? money(counts(e.value || 0) ? (e.value || 0) * eOut(lt / .6) : e.value || 0, e) + (e.label ? ' ' + String(e.label).toUpperCase() : '') : String(e.text || '').toUpperCase();
      g.save(); g.font = `800 ${size * .62}px ${FONT}`; const tw = Math.min(g.measureText(text).width, W * .62), h = size * 1.25, w = tw + h + size * .7;
      const x = side < .5 ? x0 + w / 2 : x0 - w / 2, y = H * (VERT ? .14 : .13) + i * (h + 18 * U) + bob;
      g.globalAlpha = a; g.translate(x, y); g.scale(s, s); g.rotate((side < .5 ? -1 : 1) * .02);
      g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 22 * U; g.shadowOffsetY = 6 * U; g.fillStyle = CARD; g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, h / 2); g.fill(); g.shadowColor = 'transparent';
      g.fillStyle = ACCENT; g.beginPath(); g.arc(-w / 2 + h / 2, 0, h * .4, 0, 7); g.fill(); g.restore();
      g.save(); g.globalAlpha = a; g.translate(x, y); g.scale(s, s); icon(e.icon || (e.k === 'counter' ? 'rupee' : 'star'), -w / 2 + h / 2, 0, h * .5, INK);
      fit(text, W * .62, size * .62); g.fillStyle = INK; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(text, -w / 2 + h + size * .1, size * .03); g.restore();
    });
  }
  return { transition, broll, chips, icon };
}
