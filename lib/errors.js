// Every error the studio can meet, in plain words: what happened, who fixes it, what it costs, and the buttons that
// fix it. classify(raw) turns a raw error (Google, ElevenLabs, Claude, ffmpeg...) into an "issue" the dashboard shows
// as a card (dashboard/index.html issueCard); the raw text stays under "Technical details".
//   code     - stable id (the dashboard and tests key on it)
//   service  - the outside service it comes from (lib/health.js), or '' for the studio itself
//   who      - 'you' (the owner must act), 'auto' (the studio handles it by itself), 'us' (a studio bug)
//   actions  - button ids the dashboard knows: guide, add-key, try-now, services, cast, rules, quota, as-normal, rewrite, rerender
// Order matters: the first rule that matches wins.
const RULES = [
  { code: 'GEMINI_CREDITS', service: 'gemini', test: /prepayment credits are depleted|prepaid credit|credits? (are|is) (used up|depleted)/i,
    title: 'The AI Studio key has no credit left',
    what: 'Google accepted the Gemini API key, but its AI Studio project has no prepaid credit, so Google refuses every picture and clip made with it (402).',
    who: 'you', whoText: 'You, in AI Studio: add prepaid credit to the project of this key. The studio keeps trying by itself every 10 minutes.',
    cost: 'Nothing. Refused calls are free, and everything made so far is kept.', actions: ['guide', 'services', 'try-now'] },
  { code: 'GOOGLE_BILLING', service: 'gemini', test: /eligible paid billing account/i,
    title: 'Google is refusing Gemini for this account',
    what: 'Google Cloud answers "Access requires an eligible paid billing account" for the newest Gemini models. Accounts billed in India report the same since November 2026; it is a check on the Google account, not on this video.',
    who: 'you', whoText: 'You, in Google Cloud (or add an AI Studio key). The studio keeps trying by itself every 10 minutes.',
    cost: 'Nothing. Refused calls are free, and everything made so far is kept.', actions: ['guide', 'add-key', 'try-now'] },
  { code: 'GEMINI_BUDGET', service: 'gemini', test: /Gemini budget|reached its Gemini budget|budget for today/i,
    title: 'The Gemini spending limit is reached',
    what: 'The studio stops paying Google before it goes over the limit you set: per video ("geminiBudgetPerVideo") or per day ("geminiBudgetPerDay"). Everything made so far is kept.',
    who: 'you', whoText: 'You: raise the limit on the Rules page (Budgets and prices) (or wait for tomorrow for the daily one), then press Try now.',
    cost: 'Nothing more is spent until you raise the limit.', actions: ['rules', 'guide', 'try-now'] },
  { code: 'GOOGLE_QUOTA', service: 'gemini', test: /\b429\b.*(quota|exhausted)|quota exceeded|RESOURCE_EXHAUSTED/i,
    title: 'Google\u2019s per-minute limit is full',
    what: 'This Google project may send only a few requests a minute to this model. The studio waits a minute and goes on.',
    who: 'auto', whoText: 'Nobody. It continues by itself. For faster videos, ask Google for a higher limit.',
    cost: 'Nothing.', actions: ['quota'] },
  { code: 'GOOGLE_LOCATION', service: 'gemini', test: /unsupported location|only supports global location|was not found or your project does not have access/i,
    title: 'This Gemini model is not available on that Google path',
    what: 'The studio asked Google for a model in a region that does not have it.',
    who: 'us', whoText: 'A studio setting. Press Try again; if it repeats, send the technical details to support.',
    cost: 'Nothing.', actions: ['try-now'] },
  { code: 'GOOGLE_SIGNIN', service: 'gemini', test: /Google Cloud sign-in failed|invalid_grant|PERMISSION_DENIED|Gemini \(\w+\) 40[13]/i,
    title: 'Google did not accept the studio\u2019s sign-in',
    what: 'The Google Cloud service account was rejected (deleted key, missing role, or Vertex AI turned off for the project).',
    who: 'you', whoText: 'You: check the service account and that Vertex AI is on for the project.',
    cost: 'Nothing.', actions: ['guide', 'services'] },
  { code: 'GEMINI_SETUP', service: 'gemini', test: /Gemini is not set up/i,
    title: 'Gemini is not set up',
    what: 'Character videos need Google Gemini for the photos and the clips, and no Google key is set.',
    who: 'you', whoText: 'You: add a Google service account or an AI Studio key.',
    cost: 'Nothing.', actions: ['add-key', 'services'] },
  { code: 'GEMINI_TIMEOUT', service: 'gemini', test: /Gemini did not answer within/i,
    title: 'Google took too long to answer',
    what: 'Gemini did not send the picture or clip back in time. This is usually a short problem at Google.',
    who: 'auto', whoText: 'The studio tries again by itself.',
    cost: 'Nothing for the request that timed out.', actions: ['try-now'] },
  { code: 'GEMINI_BLOCKED', service: 'gemini', test: /returned no (image|video)|SAFETY|PROHIBITED_CONTENT|IMAGE_SAFETY/i,
    title: 'Google would not make this picture or clip',
    what: 'Gemini answered without a result, usually because its safety filter did not like a word or a face in the prompt.',
    who: 'you', whoText: 'You: change the line or the character\u2019s look a little, then make it again.',
    cost: 'Nothing.', actions: ['rewrite', 'rerender'] },
  { code: 'ELEVEN_PAYMENT', service: 'elevenlabs', test: /\b402\b|payment_required|library voices|paid_plan_required/i,
    title: 'This voice is not on your ElevenLabs plan',
    what: 'The chosen voice is from the ElevenLabs library, which the free plan cannot use through the API. The studio used a built-in voice instead.',
    who: 'you', whoText: 'You: pick one of the voices on your account in Rules, or upgrade ElevenLabs.',
    cost: 'Nothing was charged.', actions: ['rules'] },
  { code: 'ELEVEN_QUOTA', service: 'elevenlabs', test: /quota_exceeded|character limit|credits? (are )?(used up|exhausted)/i,
    title: 'ElevenLabs credits are used up',
    what: 'The ElevenLabs plan has no characters left this month. The studio used a built-in voice instead.',
    who: 'you', whoText: 'You: top up or upgrade ElevenLabs, then make the video again.',
    cost: 'Nothing more.', actions: ['services', 'rerender'] },
  { code: 'ELEVEN_KEY', service: 'elevenlabs', test: /invalid_api_key|elevenlabs.*\b401\b|missing_permissions/i,
    title: 'ElevenLabs did not accept the key',
    what: 'The ElevenLabs key is wrong, was deleted, or lacks the permission this step needs.',
    who: 'you', whoText: 'You: paste a working key in Settings.',
    cost: 'Nothing.', actions: ['services'] },
  { code: 'CLAUDE_LIMIT', service: 'claude', test: /usage limit|rate.?limit|overloaded/i,
    title: 'Claude\u2019s usage limit is reached',
    what: 'Plans and scenes wait until the limit resets, then everything continues by itself.',
    who: 'auto', whoText: 'Nobody. It continues by itself.', cost: 'Nothing.', actions: [] },
  { code: 'CLAUDE_CREDIT', service: 'claude', test: /credit balance is too low|anthropic.*billing/i,
    title: 'The Claude account has no credit left',
    what: 'The Anthropic API key has run out of credit, so plans and scenes cannot be written.',
    who: 'you', whoText: 'You: add credit in the Anthropic console.', cost: 'Nothing.', actions: ['services'] },
  { code: 'CLAUDE_TIMEOUT', service: 'claude', test: /Claude timed out|no JSON in Claude reply/i,
    title: 'Claude did not finish in time',
    what: 'Claude stopped answering or answered in a broken format.',
    who: 'auto', whoText: 'Press Try again; it usually works the second time.', cost: 'A few cents for the lost answer.', actions: ['try-now'] },
  { code: 'NO_CAST_PHOTO', service: '', test: /no approved photo|has no frame yet|had no photo/i,
    title: 'A character has no approved photo yet',
    what: 'Every character needs an approved photo, so the face stays the same in every frame and clip.',
    who: 'you', whoText: 'You: make the photo, check it, press Looks right.', cost: 'About $0.03 a photo.', actions: ['cast'] },
  { code: 'THEMES_BLOCK', service: '', test: /Blocked by THEMES|not a Lemo Opuscar/i,
    title: 'The plan uses a look that is not in the theme library',
    what: 'Videos may use only the library\u2019s themes. One chapter names another look.',
    who: 'you', whoText: 'You: pick a library theme for that chapter, or rewrite the plan.', cost: 'Nothing.', actions: ['rewrite'] },
  { code: 'WORKER_LOST', service: '', test: /stopped responding/i,
    title: 'The PC making the video stopped answering',
    what: 'The render worker went quiet (asleep, restarted or out of memory). The video went back in the queue.',
    who: 'auto', whoText: 'The studio retries by itself; check that PC if it repeats.', cost: 'Nothing.', actions: ['try-now'] },
  { code: 'DISK_FULL', service: '', test: /ENOSPC|no space left/i,
    title: 'The disk is full',
    what: 'The server has no free space for the video files.',
    who: 'you', whoText: 'You: free some disk space on the server, then try again.', cost: 'Nothing.', actions: ['try-now'] },
  { code: 'RENDER_STALL', service: '', test: /Timeout|stalled|frame.*timed out/i,
    title: 'Drawing the video got stuck',
    what: 'A browser window drawing the frames stopped. The studio already retried with fewer windows.',
    who: 'auto', whoText: 'Press Try again; if it repeats, send the technical details to support.', cost: 'Nothing.', actions: ['try-now'] },
];

const UNKNOWN = { code: 'UNKNOWN', service: '', title: 'Something went wrong while making the video',
  what: 'The studio hit an error it does not know yet.', who: 'us', whoText: 'Press Try again; if it repeats, send the technical details to support.',
  cost: 'Nothing more is spent until you try again.', actions: ['try-now', 'rewrite'] };

// the owner's own pause is not an error, but it is shown with the same card
export const PAUSED = { code: 'PAUSED', service: '', title: 'Paused by you',
  what: 'Nothing is being made for this video. Everything made so far is kept.', who: 'you', whoText: 'You: press Resume when you want it made.',
  cost: 'Nothing while paused.', actions: ['try-now'] };

export function classify(raw) {
  const text = String(raw || '').replace(/^\d{1,2}:\d\d:\d\d\s*[AP]M\s*/i, '');
  const r = RULES.find(x => x.test.test(text)) || UNKNOWN;
  const { test, ...card } = r;
  return { ...card, raw: text.slice(0, 1500) };
}
// an issue as kept on a job: the card plus when it began and how often it happened
export function issueFor(raw, prev, extra = {}) {
  const c = classify(raw), same = prev && prev.code === c.code;
  return { ...c, since: same ? prev.since : Date.now(), at: Date.now(), count: same ? (prev.count || 1) + 1 : 1, ...extra };
}
export const codes = () => [...RULES.map(r => r.code), UNKNOWN.code, PAUSED.code];
