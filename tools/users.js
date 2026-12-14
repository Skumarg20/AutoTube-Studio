// Team accounts from the command line (the dashboard has the same under Settings > Team, for admins).
//   node tools/users.js add <email> <admin|editor|viewer> [name]   asks for the password twice (typing hidden)
//   node tools/users.js list
//   node tools/users.js role <email> <admin|editor|viewer>
//   node tools/users.js password <email>                           asks for a new password
//   node tools/users.js off <email> | on <email> | remove <email>
// Changes take effect at once, also while the studio runs.
import readline from 'readline';
import * as US from '../lib/users.js';

function ask(q) {
  return new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = s => { if (s.startsWith(q)) rl.output.write(q); else if (s.includes('\n') || s.includes('\r')) rl.output.write('\n'); };
    rl.question(q, a => { rl.close(); res(a); });
  });
}
async function newPw() {
  const a = await ask('Password (min 10 characters): '), b = await ask('Type it again: ');
  if (a !== b) { console.log('The two passwords are different. Nothing changed.'); process.exit(1); }
  return a;
}
const [cmd, email, arg, ...rest] = process.argv.slice(2);
const who = () => { const u = US.byEmail(email); if (!u) { console.log('No account with that email.'); process.exit(1); } return u; };
try {
  if (cmd === 'list' || !cmd) {
    const L = US.list(); if (!L.length) console.log('No team accounts yet. Add the first admin: node tools/users.js add <email> admin');
    for (const u of L) console.log(`${u.email.padEnd(36)} ${u.role.padEnd(7)} ${u.disabled ? 'OFF ' : '    '}${u.name || ''}`);
  } else if (cmd === 'add') { if (!email || !arg) throw new Error('use: add <email> <admin|editor|viewer> [name]'); const u = US.add({ email, role: arg, name: rest.join(' '), password: await newPw() }); console.log(`Added ${u.email} as ${u.role}. They sign in at http://<server>:4747/login (or the public link).`); }
  else if (cmd === 'role') { US.update(who().id, { role: arg }); console.log('Role changed (they are signed out).'); }
  else if (cmd === 'password') { US.update(who().id, { password: await newPw() }); console.log('Password changed (they are signed out).'); }
  else if (cmd === 'off' || cmd === 'on') { US.update(who().id, { disabled: cmd === 'off' }); console.log(cmd === 'off' ? 'Turned off: they cannot sign in.' : 'Turned on.'); }
  else if (cmd === 'remove') { US.remove(who().id); console.log('Removed.'); }
  else console.log('Commands: list, add, role, password, off, on, remove (see the top of this file).');
} catch (e) { console.log('Not done: ' + e.message); process.exit(1); }
