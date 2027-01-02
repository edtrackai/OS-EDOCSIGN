// Runs connect/cases.json with the file of one language against a real signing service.
//
//   SIGNING_KEY=esk_... HOOKS_TLS=folder node connect/tests/run.mjs node [docker image] [part of a case's name]
//   ... node connect/tests/run.mjs --breaks node [docker image]      every protection taken out once (breaks.json)
//
// The small program node.mjs, php.php or python.py next to this one makes the calls and says what came back. Everything is
// checked here, once for all languages. The calls go through a proxy in this program, which can also cause trouble.
//
// The words in cases.json:
//   {name}         a value from "values", from an earlier "save", or: case, key, wrongKey, screensKey (only for the screens), singleKey (of one single account), service, elsewhere, hooks
//   call, give     the call and what it is given. { "pdf": "text", "bytes": 18000000 } is a new PDF, a large one with bytes
//   expect, error  what has to come back. Only what is named is compared. { "~": "..." } is a pattern, { "length": 1 } a length
//   asks           the calls that the service was asked for, in this order
//   trouble        what happens to the first, second ... of them: null for nothing, { "wait": 1 } for a second more, { "hints": true } for a 103 before the answer
//   twice          the same call at the same moment, two times
//   slowName       seconds until the name of the service is found (only python). slowLocalhost: the same, but only for the word localhost. later: seconds until asks is looked at
//   took           seconds, at least and at most
//   saved          how many webhook secrets the software has for customer a
//   for            only these languages
//   webhook        a webhook made here. delivered: one that the service itself sent. customer: whose saved secrets, when it is not a
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { PDFDocument } from 'pdf-lib';
import { receiveHooks, sign, startProgram, until } from './help.mjs';

const breaking = process.argv[2] === '--breaks';
const [language, image, only = ''] = process.argv.slice(breaking ? 3 : 2);
const LANGUAGES = {
  node: { file: 'connect/node/osedocsign.mjs', run: ['node', 'connect/tests/node.mjs'], compares: 'timingSafeEqual(signature, right)' },
  php: { file: 'connect/php/OsEdocsign.php', run: ['php', 'connect/tests/php.php'], compares: 'if (hash_equals($right, $signature))' },
  python: { file: 'connect/python/osedocsign.py', run: ['python', 'connect/tests/python.py'], compares: 'hmac.compare_digest(signature.encode(), right)' },
};
const { file, run, compares } = LANGUAGES[language];
// No case can see how long a comparison takes. An ordinary one would tell an attacker how many letters were right.
if (!readFileSync(file, 'utf8').includes(compares)) throw new Error('The signature is not compared in constant time');
const { SIGNING_KEY: key, SCREENS_KEY: screensKey, SINGLE_KEY: singleKey, SIGNING_URL: service = 'http://localhost:3000' } = process.env;
if (!key) throw new Error('SIGNING_KEY is required');
const list = JSON.parse(readFileSync(new URL('../cases.json', import.meta.url), 'utf8'));

// --- between the software and the service --------------------------------------------------------
let asks = [], trouble = [], strayed = 0, left = 0;
const proxy = createServer(async (req, res) => {
  const body = [];
  for await (const chunk of req) body.push(chunk);
  asks.push(req.method + ' ' + req.url.split('?')[0]);
  const now = trouble.shift();
  if (now === 'silent' || now === 'drop by drop') { left++; res.on('close', () => left--); }
  if (now === 'silent') return;
  if (now?.hints) res.writeEarlyHints({ link: '</page.css>; rel=preload' });
  if (now?.wait) await pause(now.wait * 1000);
  if (now === 'letter by letter') { req.socket.write('HTTP/1.1 200 OK\r\nX-Slow: '); const timer = setInterval(() => req.socket.write('a'), 200); req.socket.on('close', () => clearInterval(timer)); return; }
  if (now === 'drop by drop') { res.writeHead(200, { 'content-length': 1000 }); const timer = setInterval(() => res.write(' '), 200); res.on('close', () => clearInterval(timer)); return; }
  if (now?.cut === 'before') return void req.socket.destroy();
  const own = () => res.writeHead(now.status, now.headers).end(now.body ?? '');
  if (now?.status && !now.passOn) return own();
  const onward = request(service + req.url, { method: req.method, headers: { ...req.headers, host: new URL(service).host, connection: 'close' } }, async answer => {
    const parts = [];
    for await (const part of answer) parts.push(part);
    const whole = Buffer.concat(parts);
    if (now?.cut === 'after') return req.socket.destroy();
    if (now?.status) return own();
    res.writeHead(answer.statusCode, { ...answer.headers, 'content-length': whole.length });
    if (now?.cut === 'half') return res.write(whole.subarray(0, whole.length / 2), () => req.socket.destroy());
    res.end(whole);
  });
  onward.on('error', () => req.socket.destroy());
  onward.end(Buffer.concat(body));
}).listen(0, '127.0.0.1');
const stranger = createServer((_req, res) => { strayed++; res.end('{}'); }).listen(0, 'localhost');
// What the service itself sends. Port 443 and a public name are the only ones it accepts.
const deliveries = [];
receiveHooks((path, headers, body) => { deliveries.push({ path, headers, body }); return 204; });
await until('the proxy', () => proxy.address() && stranger.address());

// --- the program in the other language ----------------------------------------------------------
function start(tested = file) {
  // A proxy in the settings of the computer must not get a call that stays on this computer.
  const child = startProgram(image, run, { CONNECT_FILE: tested, http_proxy: `http://localhost:${stranger.address().port}` });
  let said = '', waiting = [];
  child.stderr.on('data', part => { said += part; });
  createInterface({ input: child.stdout }).on('line', line => { said += line; waiting.shift()?.(line); });
  child.on('exit', code => { for (const each of waiting) each(JSON.stringify({ error: { message: `The program ended with ${code}: ${said.slice(-2000)}` } })); waiting = []; });
  return {
    async ask(command) {
      said = '';
      const line = await new Promise(resolve => { waiting.push(resolve); child.stdin.write(JSON.stringify(command) + '\n'); });
      await pause(20); // what it printed on the other channel can come a little later
      return JSON.parse(line);
    },
    said: () => said, end: () => child.stdin.end(),
  };
}

// --- comparing ----------------------------------------------------------------------------------
/** The first place where `is` does not have what `wanted` names, or null. */
function differs(is, wanted, at = '') {
  if (wanted === null || typeof wanted !== 'object') return isDeepStrictEqual(is, wanted) ? null : `${at || 'the answer'} is ${JSON.stringify(is)?.slice(0, 300)}, not ${JSON.stringify(wanted)}`;
  if ('~' in wanted) return typeof is === 'string' && new RegExp(wanted['~']).test(is) ? null : `${at} is ${JSON.stringify(is)?.slice(0, 300)}, which does not fit ${wanted['~']}`;
  if (is === null || typeof is !== 'object') return `${at || 'the answer'} is ${JSON.stringify(is)}`;
  for (const name in wanted) { const found = differs(is[name], wanted[name], at ? at + '.' + name : name); if (found) return found; }
  return null;
}

async function makePdf({ pdf: text, bytes = 0 }) {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(new Date(0)); pdf.setModificationDate(new Date(0));
  pdf.addPage().drawText(text);
  if (bytes) pdf.context.register(pdf.context.stream(new Uint8Array(bytes)));
  return { $bytes: Buffer.from(await pdf.save()).toString('base64') };
}
const readable = value => value?.$bytes !== undefined ? Buffer.from(value.$bytes, 'base64').toString('latin1')
  : value && typeof value === 'object' ? Object.fromEntries([...Object.entries(value).map(([name, each]) => [name, readable(each)]), ...(Array.isArray(value) ? [['length', value.length]] : [])]) : value;

// --- one case -----------------------------------------------------------------------------------
let number = 0;
const started = Date.now().toString(36);
async function check(wanted, program) {
  const secrets = Object.fromEntries(['one', 'two', 'three', 'other'].map(name => [name, 'whsec_' + randomBytes(32).toString('base64')]));
  Object.assign(secrets, { bare: secrets.one.slice(6), line: secrets.one + '\n', dirty: secrets.one.replace('_', '_!'), empty: 'whsec_', nothing: '', short: 'whsec_' + randomBytes(16).toString('base64') });
  const known = { case: `${started}-${++number}`, key, screensKey, singleKey, wrongKey: 'esk_' + randomBytes(32).toString('base64url'), service, hooks: 'hooks.example.com',
    elsewhere: `http://localhost:${stranger.address().port}/v1/caught` };
  const put = value => {
    if (Array.isArray(value)) return value.map(put);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, put(each)]));
    if (typeof value !== 'string') return value;
    // {customer} is for the file itself.
    const find = path => path === 'customer' ? '{customer}' : path.split('.').reduce((from, name) => from[name], path.split('.')[0] in known ? known : put2(path));
    const whole = /^\{([a-zA-Z][a-zA-Z0-9.]*)\}$/.exec(value);
    return whole ? find(whole[1]) : value.replace(/\{([a-zA-Z][a-zA-Z0-9.]*)\}/g, (_all, path) => find(path));
  };
  const put2 = path => { const name = path.split('.')[0]; if (!(name in list.values)) throw new Error('cases.json uses {' + path + '}, which is not known here'); return { [name]: put(list.values[name]) }; };
  const proxyUrl = `http://localhost:${proxy.address().port}`;
  await program.ask({ call: 'forget' });

  for (const [index, step] of wanted.steps.entries()) {
    const wrong = text => { throw new Error(`step ${index + 1} (${step.call ?? Object.keys(step)[0]}): ${text}`); };
    if (step.for && !step.for.includes(language)) continue;
    if (step.call === 'forget') { await program.ask({ call: 'forget' }); continue; }
    if (step.sign) { for (const email of put(step.by)) await sign(put(step.sign), email); continue; }
    const settings = { url: proxyUrl, key, ...put(wanted.settings ?? {}), ...put(step.settings ?? {}) };
    let command;
    if (step.call) {
      const give = [];
      for (const each of step.give) give.push(each?.pdf ? await makePdf(each) : put(each));
      command = { call: step.call, give, settings, twice: step.twice, slowName: step.slowName, slowLocalhost: step.slowLocalhost };
    } else {
      const { headers, body } = step.webhook ? madeWebhook(step.webhook, secrets) : await until('the webhook', () => deliveries.filter(each => each.path === put(step.delivered))[(step.number ?? 1) - 1]);
      command = { call: 'readWebhook', headers, body: { $bytes: body.toString('base64') }, parsed: step.webhook?.parsed ?? false,
        secrets: step.secrets.flatMap(name => name === 'saved' ? ['saved'] : [secrets[name] ?? put(name)]), customer: step.customer ?? put('{a}').id };
    }
    let came, seconds;
    await until('the right answer', async () => {
      asks = []; trouble = put(step.trouble ?? []); strayed = 0;
      const from = performance.now();
      came = await program.ask(command);
      seconds = (performance.now() - from) / 1000;
      return !step.until || !differs(came.result, step.until);
    });
    if (step.later) await pause(step.later * 1000);
    const said = program.said() + JSON.stringify(came);
    for (const secret of [settings.key, key, screensKey, singleKey]) if (secret?.trim() && said.includes(secret.trim().slice(0, 12))) wrong('the key is printed');
    if (step.webhook) for (const name of ['one', 'two', 'other']) if (said.includes(secrets[name].slice(6, 18))) wrong('a secret of a webhook is printed');
    if (step.error) {
      if (!came.error) wrong('no error, but ' + JSON.stringify(came.result)?.slice(0, 300));
      const found = differs(came.error, put(step.error), 'error');
      if (found) wrong(found + '\n    ' + came.error.message);
    } else if (came.error) wrong('error ' + JSON.stringify(came.error).slice(0, 1500));
    if (step.expect) { const found = differs(readable(came.result), put(step.expect)); if (found) wrong(found); }
    if (step.asks && !isDeepStrictEqual(asks, put(step.asks))) wrong('the service was asked ' + JSON.stringify(asks));
    if (trouble.length) wrong('not all the trouble was needed: ' + JSON.stringify(trouble));
    for (let i = 0; left && i < 20; i++) await pause(100);
    if (left) wrong('the connection stays open after the error');
    if (strayed) wrong('the redirect was followed');
    if (step.took && (seconds < step.took[0] || seconds > step.took[1])) wrong(`it took ${seconds.toFixed(1)} seconds`);
    if (step.saved !== undefined && came.saved?.[put('{a}').id]?.length !== (step.saved || undefined)) wrong('the saved secrets are ' + JSON.stringify(came.saved));
    if (step.save) known[step.save] = came.result;
  }
}

/** The same rule as in the service, written again here. */
function madeWebhook({ signedWith = ['one'], age = 0, time, change, signature, without, names, before }, secrets) {
  const id = 'dlv_' + randomBytes(13).toString('hex');
  time ??= String(Math.floor(Date.now() / 1000) - age);
  let body = JSON.stringify({ id: 'evt_' + randomBytes(13).toString('hex'), type: 'request.completed', occurredAt: new Date().toISOString(),
    data: { requestId: 'req_' + randomBytes(13).toString('hex'), status: 'completed', signerId: null, metadata: { name: 'Jürgen 📄', empty: '' } } }, null, 1);
  const signatures = signedWith.map(name => 'v1,' + createHmac('sha256', Buffer.from(secrets[name].slice(6), 'base64')).update(`${id}.${time}.${body}`).digest('base64'));
  if (change === 'signature') signatures[0] = signatures[0].replace(/^v1,./, all => all === 'v1,A' ? 'v1,B' : 'v1,A');
  const headers = { 'webhook-id': change === 'id' ? id + '0' : id, 'webhook-timestamp': change === 'time' ? String(Number(time) + 1) : time,
    'webhook-signature': signature ?? [...(before ? [before] : []), ...signatures].join(' '), 'content-type': 'application/json' };
  if (change === 'body') body = body.replace('completed', 'declined!');
  if (without) delete headers[without];
  return { headers: names ? Object.fromEntries(Object.entries(headers).map(([name, value]) => [names === 'Webhook-Id' ? name.replace(/(^|-)./g, letter => letter.toUpperCase()) : 'HTTP_' + name.replaceAll('-', '_').toUpperCase(), value])) : headers, body: Buffer.from(body) };
}

// --- everything, or every protection taken out once ---------------------------------------------
async function attempt(wanted, program) { try { await check(wanted, program); return null; } catch (error) { return error.message; } }
let failed = 0;
if (breaking) {
  const source = readFileSync(file, 'utf8');
  mkdirSync('dist/breaks', { recursive: true });
  for (const [index, { without, from, to, red }] of JSON.parse(readFileSync(new URL('breaks.json', import.meta.url), 'utf8'))[language].entries()) {
    const wanted = list.cases.find(each => each.case === red), broken = `dist/breaks/${index}-${file.split('/').pop()}`;
    if (!wanted || source.split(from).length !== 2) throw new Error(`breaks.json, "${without}": its case or its text is not there exactly once`);
    writeFileSync(broken, source.replace(from, () => to));
    const program = start(broken), problem = await attempt(wanted, program);
    program.end();
    if (!problem) failed++;
    console.log(problem ? `noticed      without ${without}: ${problem.split('\n')[0].slice(0, 200)}` : `NOT NOTICED  without ${without}`);
  }
} else {
  const program = start();
  const chosen = list.cases.filter(each => each.case.includes(only));
  if (!chosen.length) throw new Error('No case has this name');
  for (const wanted of chosen) {
    const problem = await attempt(wanted, program);
    if (problem) failed++;
    console.log(problem ? `WRONG  ${wanted.case}\n    ${problem}` : `ok     ${wanted.case}`);
  }
  program.end();
}
console.log(failed ? `${failed} wrong` : 'All right');
process.exit(failed ? 1 : 0);
