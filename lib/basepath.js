// Serving the studio under a path of another site (owner, 2026-12-14: https://radar.margbooks.com/autotube-studio).
// The reverse proxy (Caddy: handle_path /autotube-studio/* + header_up X-Forwarded-Prefix /autotube-studio) strips the path
// and names it in X-Forwarded-Prefix. For such a request this puts the path back where the browser needs it: the root paths
// inside HTML pages (dashboard, sign-in pages), redirect Locations and the sign-in cookie's Path. Requests without the
// header (this PC, the Cloudflare link) are not touched. Allowed prefixes: HS_BASE_PATHS (comma list), default /autotube-studio.
import { Buffer } from 'buffer';

const allowed = () => String(process.env.HS_BASE_PATHS || '/autotube-studio').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
export function prefixOf(req) {
  const h = String(req.headers['x-forwarded-prefix'] || '').trim().replace(/\/+$/, '');
  return h && /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/.test(h) && allowed().includes(h) ? h : '';
}
// root paths the dashboard and the sign-in pages use; `/${...}` = a job file path built in a template
const ROOTS = 'api|jobs|characters|library|eleven-sample|previews|login|logout|forgot|reset|connect|oauth|studio-themes|showcase|brand|healthz|index\\.html';
const RE = new RegExp(`([\"'\`(=])/(${ROOTS})(?=[/?#\"'\`\\s>]|$)`, 'g');
export function rewriteHtml(html, pre) {
  return html.replace(RE, `$1${pre}/$2`).replace(/([\"'`])\/\$\{/g, `$1${pre}/\${`).replace(/(href|action)=(["']?)\/(["'\s>])/g, `$1=$2${pre}/$3`);
}
const fixLoc = (v, pre) => typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') ? pre + v : v;
const fixCookie = (v, pre) => Array.isArray(v) ? v.map(c => fixCookie(c, pre)) : typeof v === 'string' ? v.replace(/;\s*Path=\/(;|$)/i, `; Path=${pre}/$1`) : v;

export function wrap(res, pre) {
  const setHeader = res.setHeader.bind(res), writeHead = res.writeHead.bind(res), write = res.write.bind(res), end = res.end.bind(res);
  let html = false; const chunks = [];
  const fix = (k, v) => { const n = String(k).toLowerCase(); return n === 'location' ? fixLoc(v, pre) : n === 'set-cookie' ? fixCookie(v, pre) : v; };
  res.setHeader = (k, v) => setHeader(k, fix(k, v));
  res.writeHead = (code, a, b) => {
    let headers = typeof a === 'object' && a ? a : b;
    if (headers) {
      headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, fix(k, v)]));
      const t = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type');
      if (t && /^text\/html/i.test(String(t[1]))) { html = true; for (const k of Object.keys(headers)) if (k.toLowerCase() === 'content-length') delete headers[k]; }
    }
    res._bpCode = code; res._bpHeaders = headers || {}; res._bpMsg = typeof a === 'string' ? a : undefined;
    if (!html) return res._bpMsg ? writeHead(code, res._bpMsg, res._bpHeaders) : writeHead(code, res._bpHeaders);
    return res;   // an HTML page: sent at end(), with the rewritten body and its new length
  };
  res.write = (c, ...r) => { if (!html) return write(c, ...r); if (c != null) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; };
  res.end = (c, ...r) => {
    if (!html) return end(c, ...r);
    if (c != null && typeof c !== 'function') chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
    const body = Buffer.from(rewriteHtml(Buffer.concat(chunks).toString('utf8'), pre));
    writeHead(res._bpCode, { ...res._bpHeaders, 'Content-Length': body.length });
    return end(body);
  };
}
