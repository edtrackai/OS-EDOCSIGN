// What a person's browser does on the page for signing in, over HTTPS and through Caddy.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

const base = process.env.BASE_URL, [command, email, file = ''] = process.argv.slice(2), jar = `${process.env.SPACE}/${file}.cookie`;
const post = (path, body = {}, cookie = '') => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const list = async () => (await (await fetch('http://127.0.0.1:8025/api/v1/messages?limit=500')).json()).messages.filter(message => message.To[0].Address === email);

if (command === 'enter') {
  const before = (await list()).length;
  assert.equal((await post('/sign-in/code', { email })).status, 202);
  let found;
  for (let tries = 0; tries < 60 && !found; tries++) { await new Promise(resolve => setTimeout(resolve, 500)); const now = await list(); if (now.length > before) found = now[0]; }
  assert.ok(found, 'no email came');
  const { Text } = await (await fetch('http://127.0.0.1:8025/api/v1/message/' + found.ID)).json();
  const entered = await post('/sign-in/enter', { email, code: /^[0-9A-Z]{5}-[0-9A-Z]{5}$/m.exec(Text)[0] });
  assert.equal(entered.status, 200);
  const cookie = entered.headers.get('set-cookie');
  assert.match(cookie, /^__Host-osedocsign-sign-in=sit_[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Secure$/);
  await writeFile(jar, cookie.split(';')[0]);
  console.log(`${email} signed in: ${(await entered.json()).stage}`);
} else if (command === 'open') {
  // With what the browser has kept: the status, and who it is.
  const response = await post('/sign-in/open', {}, await readFile(jar, 'utf8')), body = await response.json();
  console.log(`${response.status} ${body.view?.person.name ?? body.stage ?? body.error.code}`);
} else if (command === 'ask') {
  const response = await post('/sign-in/code', { email });
  console.log(`${response.status} ${(await response.json()).error?.code ?? 'asked'}`);
} else if (command === 'page') {
  const response = await fetch(base + (email ?? '/'));
  console.log(`${response.status} ${response.headers.get('x-frame-options')}`);
} else throw new Error('Unknown command');
