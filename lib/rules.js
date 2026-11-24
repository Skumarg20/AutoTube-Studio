// Studio rules: the fixed numbers and choices behind every video, in one place the owner can change (dashboard: Rules).
// Each rule has a default (what the studio did before it could be changed). Values live in config/settings.json:
// under "rules", or, for older settings that already existed, under their own settings key ("setting").
// Code reads a rule with rule('key') at the moment it needs it, so a change applies to the next plan or render.
import { settings, saveSettings } from './store.js';

const n = (key, label, def, min, max, step, help, extra = {}) => ({ key, type: 'number', label, def, min, max, step, help, ...extra });
const sel = (key, label, def, options, help, extra = {}) => ({ key, type: 'select', label, def, options, help, ...extra });
const yes = (key, label, def, help, extra = {}) => ({ key, type: 'bool', label, def, help, ...extra });
const col = (key, label, def, help) => ({ key, type: 'color', label, def, help });
const txt = (key, label, def, help, extra = {}) => ({ key, type: 'text', label, def, help, ...extra });

export const RULE_GROUPS = [
  { id: 'length', title: 'Video length and pace', rules: [
    n('shortLimit', 'Longest Short (seconds)', 59, 30, 180, 1, 'A Short longer than this is an error in the plan and is sped up to fit (YouTube Shorts allow up to 3 minutes; Reels 90 s).'),
    n('shortWords', 'Words in a Short', 120, 60, 300, 5, 'How many spoken words the planner writes for a Short.'),
    n('wordsPerMinute', 'Words per minute (long videos)', 150, 110, 190, 5, 'Long video script length = minutes × this.'),
    n('targetWps', 'Speaking pace target (words per second)', 2.6, 2, 3.4, 0.1, 'Lines slower than this are played a little faster by the pace fix.'),
    n('slowWps', 'A line is "slow" below (words per second)', 2.2, 1.6, 3, 0.1, 'Shown as slow in the pace report.'),
    n('deadAir', 'Longest pause inside a line (seconds)', 0.4, 0.2, 1.5, 0.05, 'Longer pauses are shortened.'),
    n('maxLineSpeed', 'Most a line may be sped up', 1.15, 1, 1.4, 0.01, 'The pace fix never plays a line faster than this.'),
    yes('autoPaceFix', 'Fix the pace automatically', true, 'Cut long silences and speed up dragged lines before the video is made.', { setting: 'autoPaceFix' }),
  ] },
  { id: 'character', title: 'Character videos', rules: [
    n('maxCast', 'Most characters in a video', 3, 1, 4, 1, 'Cast size the planner may design.'),
    n('maxOnWords', 'Most words in an on-camera line', 11, 5, 18, 1, 'Short on-camera lines cost less and keep the picture moving.'),
    n('maxOnRun', 'On-camera lines in a row (at most)', 2, 1, 5, 1, 'After this many, a styled scene comes in between.'),
    n('minOnShare', 'Share of lines on camera (at least, %)', 40, 10, 90, 5, 'The faces carry the video: the hook, reactions and the call to action.', { scale: 100 }),
    n('characterWordsPerSecond', 'Actors\' speaking pace (words per second)', 2.6, 2, 3.4, 0.1, 'Clips slower than this are sped up a little.', { setting: 'characterWordsPerSecond' }),
    n('maxClipSpeed', 'Most an actor\'s clip may be sped up', 1.15, 1, 1.3, 0.01, 'Lip-sync stays right up to about 1.15.'),
    sel('characterResolution', 'On-camera clip quality', '720p', [['720p', '720p ($0.07/s)'], ['1080p', '1080p ($0.10/s, sharper close-ups)']], 'Every second of a seen clip is paid at this price.', { setting: 'characterResolution' }),
    sel('characterVoiceOnlyResolution', 'Voice-only line quality', '360p', [['360p', '360p ($0.02/s, never seen)'], ['720p', '720p ($0.07/s)']], 'Only the sound of these clips is used, so 360p is enough.', { setting: 'characterVoiceOnlyResolution' }),
  ] },
  { id: 'editing', title: 'Editing, transitions and graphics', rules: [
    n('transitionSpeed', 'Transition length (×)', 1, 0.5, 2, 0.05, '1 = as designed; 0.7 = snappier; 1.4 = slower, softer.'),
    yes('transitionWhoosh', 'Whoosh sound on transitions', true, 'A soft whoosh on whip, pan, zoom and wipe transitions.'),
    n('jcut', 'J-cut: voice before picture (seconds)', 0.12, 0, 0.5, 0.01, 'The next speaker is heard this much before they are seen.'),
    n('closeZoom', 'Close shot zoom', 1.22, 1, 1.5, 0.01, 'How much closer the close shot is (above ~1.3 gets soft on 720p clips).'),
    n('brollShare', 'B-roll cards on at most (% of on-camera lines)', 40, 0, 100, 5, 'Claude\'s editor adds graphic cut-aways on up to this share of lines.'),
    n('minBrollWords', 'B-roll only on lines of at least (words)', 7, 3, 15, 1, 'Short lines keep the face.'),
    col('accentColor', 'Graphics accent colour', '#ffd400', 'The yellow line and dots on B-roll cards and chips.'),
    col('cardColor', 'Graphics card colour', '#ffffff', 'B-roll cards and chips.'),
    col('inkColor', 'Graphics text colour', '#15171c', 'Words and icons on cards.'),
  ] },
  { id: 'subtitles', title: 'Subtitles (default for new videos)', rules: [
    sel('capStyle', 'Subtitles', 'word', [['word', 'Word by word'], ['phrase', 'Whole phrase'], ['off', 'Off']], 'Each video can still change it in its plan.'),
    sel('capPosition', 'Where', 'low', [['low', 'Low'], ['middle', 'Middle'], ['high', 'Top']], ''),
    sel('capSize', 'Size', 'm', [['m', 'Normal'], ['l', 'Big'], ['xl', 'Very big']], ''),
    sel('capFont', 'Font', 'barlow', [['barlow', 'Barlow'], ['kanit', 'Kanit italic'], ['dela', 'Dela Gothic'], ['hand', 'Handwritten']], ''),
    sel('capColor', 'Said word colour', 'yellow', [['yellow', 'Yellow'], ['green', 'Green'], ['cyan', 'Cyan'], ['pink', 'Pink'], ['orange', 'Orange'], ['red', 'Red'], ['white', 'White']], ''),
    sel('capWords', 'Words at a time', '3', [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5']], 'For Shorts; long videos use 5 unless a video says otherwise.'),
    sel('capText', 'Text colour', 'white', [['white', 'White'], ['yellow', 'Yellow'], ['black', 'Black']], ''),
    sel('capOutline', 'Outline', 'thick', [['thick', 'Thick outline'], ['thin', 'Thin outline'], ['none', 'No outline']], ''),
    sel('capBox', 'Box behind', 'none', [['none', 'No box'], ['dark', 'Dark box'], ['light', 'Light box']], ''),
    sel('capCase', 'Letters', 'upper', [['upper', 'CAPITALS'], ['normal', 'Normal case']], ''),
    sel('capAnim', 'Said word moves', 'pop', [['pop', 'Pop'], ['bounce', 'Bounce'], ['none', 'No animation']], ''),
  ] },
  { id: 'audio', title: 'Sound and picture', rules: [
    n('musicVolume', 'Music volume (%)', 100, 0, 200, 5, '100 = as mixed now.', { scale: 100 }),
    n('sfxVolume', 'Sound effects volume (%)', 100, 0, 200, 5, '', { scale: 100 }),
    n('voiceVolume', 'Voice volume (%)', 100, 50, 150, 5, '', { scale: 100 }),
    n('duckDb', 'Music lowered under speech (dB)', 11, 0, 24, 1, 'How much quieter the music gets while someone speaks.'),
    sel('musicSource', 'Background music', 'library', [['library', 'From the Library (the channel\'s music)'], ['generated', 'Made by the studio (generated score)']], 'Library: a track tagged Background music for the video\'s channel (or all channels); with none, the studio makes the score. A video can pick its own track in its plan.'),
    sel('fps2', 'Frames per second', 30, [[24, '24 (film)'], [25, '25'], [30, '30 (default)'], [60, '60 (smooth, slower to make)']], 'Higher takes longer to render.', { setting: 'fps2', numeric: true }),
  ] },
  { id: 'cost', title: 'Budgets and prices', rules: [
    n('geminiBudgetPerVideo', 'Gemini budget per video ($)', 6, 1, 100, 0.5, 'A video stops asking Gemini for more when it reaches this.', { setting: 'geminiBudgetPerVideo' }),
    n('geminiBudgetPerDay', 'Gemini budget per day ($)', 25, 1, 500, 1, 'All videos together.', { setting: 'geminiBudgetPerDay' }),
    n('elevenUsdPer1kChars', 'ElevenLabs price per 1,000 characters ($)', 0, 0, 1, 0.01, '0 on the free plan; your plan price makes the voice cost show in Costs.', { setting: 'elevenUsdPer1kChars' }),
  ] },
  { id: 'logo', title: 'Logo on every video', rules: [
    yes('logoOn', 'Put the logo on the videos', false, 'One logo, the same on every video (Library: upload it with type Logo).'),
    sel('logoItem', 'Logo', '', [], 'From the Library (type Logo). A logo marked for one channel goes only on the videos of that channel; "All channels" goes on every video.', { dynamic: 'logos' }),
    sel('logoPos', 'Where', 'tr', [['tr', 'Top right'], ['tl', 'Top left'], ['tc', 'Top centre'], ['br', 'Bottom right'], ['bl', 'Bottom left'], ['bc', 'Bottom centre']], ''),
    n('logoSize', 'Size (% of the width)', 16, 6, 45, 1, '', { scale: 100 }),
    n('logoOpacity', 'Opacity (%)', 100, 10, 100, 5, '', { scale: 100 }),
    n('logoMargin', 'Gap from the edge (% of the width)', 4, 0, 12, 1, '', { scale: 100 }),
    sel('logoWhen', 'When', 'all', [['all', 'Whole video'], ['start', 'First 3 seconds'], ['end', 'Last 4 seconds'], ['screens', 'Only on screens, not on people'], ['clips', 'Only on people']], ''),
    sel('logoBg', 'Background', 'none', [['none', 'None'], ['light', 'White pill'], ['dark', 'Dark pill']], 'A pill keeps the logo readable on busy pictures.'),
  ] },
  { id: 'voice', title: 'Voice', rules: [
    sel('voice', 'Narrator voice (default)', 'bf_emma', [], 'Your ElevenLabs voices first, then the free built-in voices. A video can pick its own voice in its plan.', { setting: 'voice', dynamic: 'voices' }),
    n('voiceSpeed', 'Narrator speed', 0.97, 0.8, 1.2, 0.01, 'The built-in and ElevenLabs narrator.', { setting: 'voiceSpeed' }),
    txt('hindiVoice', 'Hindi narrator (built-in)', 'hi-IN-MadhurNeural', 'Used for Hindi narration when no ElevenLabs voice is set.', { setting: 'hindiVoice' }),
  ] },
];
const BY_KEY = new Map(RULE_GROUPS.flatMap(g => g.rules.map(r => [r.key, r])));

function coerce(r, v) {
  if (v === undefined || v === null || v === '') return r.def;
  if (r.type === 'number' || r.numeric) { const x = +v; return Number.isFinite(x) ? Math.min(r.max ?? x, Math.max(r.min ?? x, x)) : r.def; }
  if (r.type === 'bool') return v === true || v === 'true' || v === 1;
  if (r.dynamic === 'voices') return /^(eleven:[A-Za-z0-9]{8,40}|[a-z]{2}_[a-z]+|[a-z]{2}-[A-Z]{2}-\w+)$/.test(String(v)) ? String(v) : r.def;
  if (r.dynamic === 'logos') return /^L\w+$/.test(String(v)) ? String(v) : '';
  if (r.type === 'select') return r.options.some(([o]) => String(o) === String(v)) ? v : r.def;
  if (r.type === 'color') return /^#[0-9a-f]{6}$/i.test(v) ? v : r.def;
  return String(v).slice(0, 120);
}
// a rule's value; percentages (scale 100) come back as fractions (40 -> 0.4)
export function rule(key) {
  const r = BY_KEY.get(key); if (!r) throw new Error('unknown rule ' + key);
  const s = settings(), v = coerce(r, r.setting ? s[r.setting] : (s.rules || {})[key]);
  return r.scale ? v / r.scale : v;
}
// all rules with their current values (as shown, percentages as percentages); "lists" fills the menus that depend on what
// the studio has: { voices: [[value, label]], logos: [[id, name, url]] }
export function rulesView(lists = {}) {
  const s = settings();
  return RULE_GROUPS.map(g => ({ ...g, rules: g.rules.map(r => ({ ...r, ...(r.dynamic ? { options: lists[r.dynamic] || [] } : {}), value: coerce(r, r.setting ? s[r.setting] : (s.rules || {})[r.key]) })) }));
}
export const BUILT_IN_VOICES = ['bf_emma', 'bf_isabella', 'bf_alice', 'bf_lily', 'af_heart', 'af_bella', 'af_nicole', 'bm_george', 'bm_lewis', 'bm_fable', 'am_michael', 'hf_alpha', 'hf_beta', 'hm_omega'];
// the studio logo (Rules > Logo on every video), or null
export function logoRule() {
  if (!rule('logoOn') || !rule('logoItem')) return null;
  return { item: rule('logoItem'), pos: rule('logoPos'), size: rule('logoSize'), opacity: rule('logoOpacity'), margin: rule('logoMargin'), when: rule('logoWhen'), bg: rule('logoBg') };
}
// save a { key: value } patch; unknown keys are ignored; "reset": true puts every rule back to its default
export function saveRules(patch = {}, reset = false, lists = {}) {
  const s = settings(), rules = reset ? {} : { ...(s.rules || {}) }, top = {};
  for (const r of BY_KEY.values()) {
    if (reset) { if (r.setting) top[r.setting] = undefined; continue; }
    if (!(r.key in patch)) continue;
    const v = coerce(r, patch[r.key]);
    if (r.setting) top[r.setting] = v; else rules[r.key] = v;
  }
  saveSettings({ ...top, rules });
  return rulesView(lists);
}
// the subtitle look a new video starts from (a video's own choices win)
export const captionDefaults = () => ({ style: rule('capStyle'), position: rule('capPosition'), size: rule('capSize'), font: rule('capFont'), color: rule('capColor'), words: String(rule('capWords')), text: rule('capText'), outline: rule('capOutline'), box: rule('capBox'), case: rule('capCase'), anim: rule('capAnim') });
