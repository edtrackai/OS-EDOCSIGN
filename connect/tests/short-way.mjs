// Does what "From nothing to the first signed document" in docs/connect.md says: the commands word for word, and the rest in a browser.
// The local trial must run already, in a folder that can be thrown away: this changes its .env, and makes the folder my-software beside it.
//
//   CHROME_EXECUTABLE=/usr/bin/google-chrome node connect/tests/short-way.mjs node|php|python
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { signFromLink } from '../../examples/outside-client/client.mjs';
import { until } from './help.mjs';

const language = process.argv[2], windows = process.platform === 'win32';
const way = readFileSync('docs/connect.md', 'utf8').split('\n## ').find(part => part.startsWith('From nothing to the first signed document'));
const [trial, allow, key, ...programs] = [...way.matchAll(/```sh\n([\s\S]*?)```/g)].map(([, commands]) => commands);
assert.equal(trial, 'bash scripts/compose-demo.sh\n');
const program = programs[{ node: 0, php: 1, python: 2 }[language]], page = 'http://localhost:5050', mails = 'http://localhost:8025';
for (const address of [page, mails]) assert.ok(way.includes(address), address + ' is not in the guide');

const run = commands => {
  // As the guide says, Python has another name on Windows.
  const child = spawn('bash', ['-c', 'set -e\n' + (windows ? commands.replace('python3', 'python') : commands)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !windows });
  const it = { said: '', ended: null, end: () => windows ? spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }) : process.kill(-child.pid) };
  for (const output of [child.stdout, child.stderr]) output.on('data', part => { it.said += part; });
  child.on('exit', code => { it.ended = code; });
  return it;
};
const answers = at => fetch(at).then(answer => answer.ok, () => false);
/** fetch always names the real host, so this one asks with another name. */
const asked = host => new Promise((resolve, reject) => {
  request(page + '/signing-link', { method: 'POST', headers: { host } }, answer => { answer.resume(); resolve(answer.statusCode); }).on('error', reject).end();
});
async function start(commands) {
  const it = run(commands);
  await until('the program', () => { if (it.ended !== null) throw new Error(it.said); return answers(page); });
  return it;
}
const browser = await chromium.launch({ ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : { channel: 'chrome' }), headless: true });
let it;
try {
  if (!readFileSync('.env', 'utf8').includes(page)) {
    // Somebody who forgot the second step reads which setting it is.
    it = await start(key + program);
    const forgot = await browser.newPage();
    await forgot.goto(page);
    await forgot.getByText(`add ${page} to the setting OFFICE_FRAME_ORIGINS`).waitFor({ timeout: 20_000 });
    console.log('ok     without the second step, the page says which setting is missing');
    it.end();
    await until('the end of the program', async () => !await answers(page));
  }
  // One terminal for everything, without waiting in between: that is how somebody pastes it.
  it = await start(allow + key + program);
  await until('the signing service', () => answers('http://localhost:3000/readyz'));
  // A hostile website that gives its own name the address of this computer gets no link.
  for (const [host, wanted] of [['localhost:5050', 200], ['127.0.0.1:5050', 200], ['evil.example.com:5050', 403], ['localhost', 403]])
    assert.equal(await asked(host), wanted, 'a link for ' + host);
  const software = await browser.newPage(), office = software.frameLocator('iframe');
  software.setDefaultTimeout(20_000);
  await software.goto(page);
  await office.getByRole('button', { name: 'New document' }).click();
  const pdf = await PDFDocument.create(), email = `short-way-${Date.now()}@example.com`;
  pdf.addPage().drawText('Any PDF');
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles({ name: 'any.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
  await office.getByLabel('Full name').fill('Ben Example');
  await office.getByLabel('Email address').fill(email);
  await office.getByRole('button', { name: 'Next: where they sign' }).click();
  await office.getByRole('button', { name: 'Add a signature page at the end' }).click();
  await office.getByRole('checkbox').check();
  await office.getByRole('button', { name: 'Send to Ben Example' }).click();
  await office.getByText('Sent. ').waitFor();
  const link = await until('the email', async () => {
    const { messages } = await (await fetch(`${mails}/api/v1/search?query=${encodeURIComponent('to:' + email)}`)).json();
    return messages.length && (await (await fetch(`${mails}/api/v1/message/${messages[0].ID}`)).json()).Text.match(/https?:\/\/\S+\/sign\/\S+#t=[\w-]+/)?.[0];
  });
  await signFromLink(link);
  const id = link.match(/req_[a-z0-9]+/)[0], file = `../my-software/${id}.pdf`;
  await until('the signed PDF', async () => {
    await software.getByRole('button', { name: 'Fetch signed documents' }).click();
    return software.getByText(id + '.pdf').waitFor({ timeout: 1000 }).then(() => true, () => false);
  });
  assert.ok(existsSync(file) && readFileSync(file, 'latin1').startsWith('%PDF'), file);
  assert.equal(await software.getByRole('alert').count(), 0);
  console.log(`ok     from nothing to the first signed document, with ${language}`);
} catch (error) {
  console.error(error, '\nThe terminal said:\n' + it?.said.replace(/esk_[\w-]+/g, 'esk_…'));
  process.exitCode = 1;
}
it?.end();
await browser.close();
