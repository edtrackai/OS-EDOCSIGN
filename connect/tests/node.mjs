// Makes the calls that run.mjs asks for, one line of JSON for each, and says what came back.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
const { Signing, SigningError, readWebhook } = await import(pathToFileURL(process.env.CONNECT_FILE).href);

const bytes = value => value?.$bytes === undefined ? value : Buffer.from(value.$bytes, 'base64');
const plain = value => value instanceof Uint8Array ? { $bytes: Buffer.from(value).toString('base64') }
  : value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).map(([name, each]) => [name, plain(each)])) : value;
let saved = {}, signing, kept, keptFor;
const text = id => { if (typeof id !== 'string') throw new Error('The id of the customer came back as ' + typeof id); return id; };

async function answer({ call, give, settings, headers, body, parsed, secrets, customer, twice }) {
  if (call === 'forget') { saved = {}; kept = null; return null; }
  if (call === 'readWebhook') return readWebhook(headers, parsed ? JSON.parse(bytes(body)) : bytes(body), secrets.flatMap(secret => secret === 'saved' ? saved[customer] : [secret]));
  const webhook = settings.webhook && { url: settings.webhook, secrets: async id => saved[text(id)] ?? [], save: async (id, secret) => { (saved[text(id)] ??= []).push(secret); } };
  // One object for the same settings, as in a program that goes on running.
  if (!kept || keptFor !== JSON.stringify(settings)) { keptFor = JSON.stringify(settings); kept = null; }
  signing = kept ??= new Signing({ url: settings.url, key: settings.key ?? undefined, timeout: settings.timeout, webhook });
  if (give[2]?.body?.$bytes) give[2].body = bytes(give[2].body);
  if (twice) return Promise.all([1, 2].map(() => signing[call](...give.map(bytes))));
  return signing[call](...give.map(bytes));
}
for await (const line of createInterface({ input: process.stdin })) {
  signing = null;
  let result;
  try { result = { result: plain(await answer(JSON.parse(line))) ?? null }; } catch (error) {
    const { message, code, status, issues, requestId, retryAfter } = error;
    // What a careless program would print or log. None of it may show the key.
    console.error(inspect(error, { depth: 9, showHidden: true }), error.stack, inspect(signing, { depth: 9, showHidden: true }), JSON.stringify(signing));
    result = { error: { own: error instanceof SigningError, message, code, status, issues, requestId, retryAfter } };
  }
  console.log(JSON.stringify({ ...result, saved }));
}
