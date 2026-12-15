// The studio's name and logo on the sign-in page, the emails and the dashboard. A company install puts its own in
// data/brand/ (left out of the public release, so that stays "AutoTube Studio"):
//   brand.json      {"name": "MargBooks Studio", "short": "Studio"}   short = the word next to the logo in the dashboard bar
//   logo.png        the logo for light backgrounds (sign-in page)
//   logo-white.png  the logo for dark backgrounds (dashboard bar)
import fs from 'fs'; import path from 'path';
import { ROOT } from './store.js';

export const DEFAULT_NAME = 'AutoTube Studio';
const DIR = path.join(ROOT, 'data', 'brand');
let cache = null, at = 0;
export function brand() {
  if (cache && Date.now() - at < 10e3) return cache;
  let j = {}; try { j = JSON.parse(fs.readFileSync(path.join(DIR, 'brand.json'), 'utf8')); } catch { }
  const name = String(j.name || DEFAULT_NAME).trim().slice(0, 60) || DEFAULT_NAME;
  cache = { name, short: String(j.short ?? name).trim().slice(0, 30), logo: fs.existsSync(logoFile(false)), logoDark: fs.existsSync(logoFile(true)) };
  at = Date.now(); return cache;
}
export const logoFile = dark => path.join(DIR, dark ? 'logo-white.png' : 'logo.png');
export const branded = () => { const b = brand(); return b.name !== DEFAULT_NAME || b.logo || b.logoDark; };
