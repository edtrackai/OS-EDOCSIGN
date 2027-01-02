// What an example program does with webhooks: what it saves, who can read it, and how often it tries. A small stand-in plays the signing service.
// Every protection is then taken out once, and this has to notice it.
//
//   node connect/tests/events.mjs node [docker image]
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { startProgram, until } from './help.mjs';

const [language, image] = process.argv.slice(2), linux = process.platform !== 'win32';
const { file, run, breaks } = {
  node: { file: 'server.mjs', run: 'node', breaks: [
    ['the check of the folder', 'uid !== process.getuid() || mode & 0o022', 'false', linux],
    ['the private files', 'process.umask(0o077);', '', linux],
    ['waiting longer', 'nextTry: now + wait }', 'nextTry: 0 }'],
    ['giving up', 'now - event.savedAt > 3 * 24 * 3600', 'false'],
    ['a try before giving up', 'if (now < event.nextTry && event.nextTry <= now + 3600)', 'if (now < event.nextTry && event.nextTry <= now + 3600 || now - event.savedAt > 259200)'],
    ['the clock that was wrong', ' && event.nextTry <= now + 3600', ''],
    ['the same event at the same moment', ["`${path}.${randomUUID()}.new`", 'if (!stored()) throw error;'], ["path + '.new'", 'throw error;']]] },
  php: { file: 'server.php', run: 'php', breaks: [
    ['reading without leaving a file', 'if (!$change && !is_file($path)) {', 'if (false) {'],
    ['the check of the folder', 'fileperms($folder) & 0022', 'false', linux],
    ['the private files', 'umask(0077);', '', linux],
    ['waiting longer', "'nextTry' => time() + $wait]", "'nextTry' => 0]"],
    ['giving up', "time() - $event['savedAt'] > 3 * 24 * 3600", 'false'],
    ['a try before giving up', "$event['nextTry'] <= time() + 3600) {", "$event['nextTry'] <= time() + 3600 || time() - $event['savedAt'] > 259200) {"],
    ['the clock that was wrong', " && $event['nextTry'] <= time() + 3600", ''],
    ['the check that it is a folder', ' || !is_dir($folder)', ''],
    ['the check of the home folder', "!$home || !is_dir($home)", 'false']] },
  python: { file: 'server.py', run: 'python', breaks: [
    ['the check of the folder', 'found.st_uid != os.getuid() or found.st_mode & 0o022', 'False', linux],
    ['the private files', 'os.umask(0o077)', 'pass', linux],
    ['waiting longer', '"nextTry": now + wait}', '"nextTry": 0}'],
    ['giving up', 'now - event["savedAt"] > 3 * 24 * 3600', 'False'],
    ['a try before giving up', 'if now < event["nextTry"] <= now + 3600:', 'if now < event["nextTry"] <= now + 3600 or now - event["savedAt"] > 259200:'],
    ['the clock that was wrong', 'event["nextTry"] <= now + 3600', 'event["nextTry"]'],
    ['the same event at the same moment', ['f".{uuid.uuid4()}.new"', 'if not stored():'], ['".new"', 'if True:']]] },
}[language];

// --- the stand-in for the service ---
const secret = 'whsec_' + randomBytes(32).toString('base64'), pdf = '%PDF-1.7 signed', asked = [];
const service = createServer((req, res) => {
  req.resume();
  asked.push(req.url);
  const say = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  const sha256 = createHash('sha256').update(pdf).digest('hex');
  if (req.url.startsWith('/v1/accounts/')) return say(200, { id: 'acc_1' });
  if (req.url === '/v1/webhook-endpoints') return req.method === 'GET' ? say(200, []) : say(201, { id: 'whk_1', secret });
  if (req.url === '/v1/office-sessions') return say(201, { url: 'http://localhost/office#c=1', expiresAt: new Date().toISOString() });
  if (req.url.startsWith('/v1/signature-requests/req_good/files/')) return res.end(pdf);
  if (req.url === '/v1/signature-requests/req_good') return say(200, { hashes: { sealed: sha256, certificate: sha256, proof: sha256 } });
  return say(404, { error: { code: 'not_found' } });
}).listen(0, 'localhost');
await until('the stand-in', () => service.address());

mkdirSync('dist/events', { recursive: true });
const software = 'http://localhost:4000';
function start(program, home) {
  const child = startProgram(image, [run, program], { SIGNING_URL: `http://localhost:${service.address().port}`, SIGNING_API_KEY: 'esk_test', PUBLIC_URL: 'https://hooks.example.com',
    SIGNED_FOLDER: '', HOME: home, USERPROFILE: home, PYTHONDONTWRITEBYTECODE: '1' }, 'dist/events');
  const it = { said: '', code: null, ended: new Promise(resolve => child.on('exit', code => { it.code = code ?? 1; resolve(it.code); })), end: async () => { child.kill(); await it.ended; } };
  for (const output of [child.stdout, child.stderr]) output.on('data', part => { it.said += part; });
  return it;
}
function send(event, customer = 'customer-1', signedWith = secret) {
  const body = JSON.stringify(event), time = String(Math.floor(Date.now() / 1000)), id = 'dlv_' + randomBytes(8).toString('hex');
  const signature = 'v1,' + createHmac('sha256', Buffer.from(signedWith.slice(6), 'base64')).update(`${id}.${time}.${body}`).digest('base64');
  return fetch(`${software}/signing-webhook/${customer}`, { method: 'POST', body, headers: { 'webhook-id': id, 'webhook-timestamp': time, 'webhook-signature': signature } }).then(answer => answer.status);
}
const completed = (id, requestId) => ({ id, type: 'request.completed', data: { requestId, metadata: { record: 'flat-4' } } });

async function check(program) {
  const refuses = async (home, why, sentence) => {
    const it = start(program, home);
    await Promise.race([it.ended, until('the address', () => it.said.includes('Open http'))]);
    const { code, said } = it;
    await it.end();
    assert.ok(code, 'it starts with ' + why);
    assert.match(said, sentence);
  };
  const other = mkdtempSync('dist/events/file-');
  writeFileSync(other + '/.osedocsign-example', '');
  await refuses(other, 'a file where the folder should be', /\.osedocsign-example/);
  if (language === 'php') await refuses('/no-such-folder', 'no home folder', /finds no home folder/);
  if (linux) {
    const open = mkdtempSync('dist/events/open-');
    mkdirSync(open + '/.osedocsign-example');
    chmodSync(open + '/.osedocsign-example', 0o777);
    await refuses(open, 'a folder that others can change', /Other users of this computer can change the folder/);
  }
  const home = mkdtempSync('dist/events/home-'), folder = home + '/.osedocsign-example', all = () => readdirSync(home, { recursive: true }).length;
  const it = start(program, home);
  try {
    const address = await until('the address', () => it.said.match(/Open (\S+)/)?.[1]);
    await until('the program', () => fetch(software).then(() => true, () => false));
    const cookie = (await fetch(address, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(software + '/signing-link', { method: 'POST', headers: { cookie } })).status, 200, it.said);

    // Strangers leave nothing behind.
    const before = all(), stranger = 'whsec_' + randomBytes(32).toString('base64');
    for (let i = 0; i < 20; i++) assert.equal(await send(completed('evt_stranger', 'req_good'), 'nobody-' + i, stranger), 400);
    assert.equal(all(), before, 'unsigned calls made files');

    asked.length = 0;
    // The program was off for four days: one of these can still be finished, the other one cannot. For the third one, the clock was five hours ahead.
    const now = Math.floor(Date.now() / 1000), put = (name, more) => writeFileSync(`${folder}/evt_${name}.json`, JSON.stringify({ customerId: 'customer-1', record: name, savedAt: now, tries: 0, nextTry: 0, ...more }));
    put('old', { requestId: 'req_old', savedAt: now - 4 * 24 * 3600 });
    put('late', { requestId: 'req_good', savedAt: now - 4 * 24 * 3600 });
    put('ahead', { requestId: 'req_good', tries: 1, nextTry: now + 5 * 3600 });
    // One event, many times at once.
    for (let round = 0; round < 5; round++) {
      const answers = await Promise.all(Array.from({ length: 5 }, () => send(completed('evt_good' + round, 'req_good'))));
      assert.deepEqual([...new Set(answers)], [204], it.said.slice(-1000));
    }
    assert.equal(await send(completed('evt_never', 'req_never')), 204);
    await until('the signed PDFs', () => it.said.match(/Signed: flat-4/g)?.length === 5);
    await pause(6000);
    for (const name of ['late', 'ahead']) assert.match(it.said, new RegExp('Signed: ' + name), `${name} was not finished`);
    assert.equal(readFileSync(folder + '/req_good.pdf', 'latin1'), pdf);
    if (linux) {
      assert.equal(statSync(folder).mode & 0o777, 0o700);
      for (const name of readdirSync(folder)) if (!/^evt_(old|late|ahead)/.test(name)) assert.equal(statSync(`${folder}/${name}`).mode & 0o777, 0o600, name + ' can be read by others');
    }
    // Nobody can finish these two: one is tried less and less often, and the old one is given up.
    await until('the end of the old one', async () => it.said.includes('GIVEN UP') || (await pause(500), it.said.match(/req_old is tried/g)?.length));
    assert.match(it.said, /GIVEN UP after three days: req_old of customer-1/);
    assert.ok(existsSync(folder + '/evt_old.failed'));
    assert.equal(asked.filter(path => path.includes('req_old')).length, 1, 'one try before it is given up');
    await pause(22_000);
    const tries = asked.filter(path => path.includes('req_never')).length;
    assert.ok(tries >= 2 && tries <= 3, `tried ${tries} times in about half a minute`);
    assert.equal(it.said.match(/GIVEN UP/g).length, 1);
    assert.equal(it.said.match(/Signed: /g).length, 7, 'an event was handled twice');
  } finally { await it.end(); }
}

let failed = 0;
const attempt = program => check(program).then(() => null, error => error.message);
const problem = await attempt('examples/connect/' + file);
console.log(problem ? 'WRONG  the events of the example program\n' + problem : 'ok     the events of the example program');
if (problem) failed++;
const source = readFileSync('examples/connect/' + file, 'utf8');
for (const [index, [without, from, to, here = true]] of breaks.entries()) {
  const wanted = [from].flat(), instead = [to].flat();
  for (const text of wanted) if (source.split(text).length !== 2) throw new Error(`"${without}": its text is not there exactly once`);
  if (!here) continue; // Windows has no such rights
  // As deep as the real one, so that it finds the connection file.
  const broken = `dist/events/${index}-${file}`;
  writeFileSync(broken, wanted.reduce((text, each, i) => text.replace(each, () => instead[i]), source));
  const found = await attempt(broken);
  if (!found) failed++;
  console.log(found ? `noticed      without ${without}: ${found.split('\n')[0].slice(0, 200)}` : `NOT NOTICED  without ${without}`);
}
process.exit(failed ? 1 : 0);
