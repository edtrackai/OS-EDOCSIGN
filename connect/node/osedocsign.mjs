/**
 * Connects your software to OS-EDOCSIGN. Copy this file, and osedocsign.d.mts if you use TypeScript.
 * It needs Node 22 or newer and no packages. Use it on your server only: the key must never reach a browser.
 *
 *   import { Signing, readWebhook } from './osedocsign.mjs';
 *   const signing = new Signing({ url: 'https://signing.example.com', key: process.env.SIGNING_API_KEY });
 *   const { url } = await signing.link({ id: 'user-42', name: 'Ann Example' }, { id: 'customer-7', name: 'Customer Ltd' });
 *
 * `customer` is the company that the person works in: your own permanent id for it, and its name. Leave it out when your
 * key belongs to one single account. Every call that goes wrong throws a SigningError.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

const sha256 = (...parts) => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest('hex');
/** The ends of a request. With a webhook address set, your server hears about these. */
const ENDS = ['request.completed', 'request.declined', 'request.voided', 'request.expired', 'request.completion_failed'];
/** A longer `Retry-After` is not waited for. The error tells you, and you try again later. */
const LONGEST_WAIT = 10;

/** `status` is 0 when no usable answer came. `issues` can hold names of people, so they are not in the message. */
export class SigningError extends Error {
  constructor(message, { code, status = 0, issues = [], requestId = null, retryAfter = null }) {
    super(message);
    this.name = 'SigningError';
    Object.assign(this, { code, status, issues, requestId, retryAfter });
  }
}
/** An unset setting would otherwise pass as the text "undefined". */
const fits = (value, pattern) => (typeof value === 'string' || typeof value === 'number') && pattern.test(value);
const wrongInput = message => new SigningError(message, { code: 'wrong_input' });

export class Signing {
  #url; #key; #webhook; #timeout; #known = new Set(); // customers whose account exists

  /**
   * `webhook` is optional. Every customer then gets a webhook at the address `webhook.url`, in which `{customer}` stands for
   * the customer's id, with a secret of its own. The service shows a secret only once, so your software keeps them:
   *   webhook: { url: 'https://app.example.com/signing-webhook/{customer}',
   *              secrets: async customerId => [...],            // all that you saved for this customer, or an empty list
   *              save: async (customerId, secret) => { ... } }  // add it to that list, and keep the earlier ones
   * When your key belongs to one single account and you leave out the customer, leave {customer} out of the address too. The customer's id is then an empty text.
   * When a webhook cannot be registered, the link fails with that error, on purpose: otherwise nobody would notice that no
   * webhook ever comes. The error 403 `insufficient_scope` then means that the key has no `webhooks:manage`.
   */
  constructor({ url, key, webhook, timeout = 10 }) {
    // The key travels with every call, so nothing but https is good enough, except on your own computer.
    if (!fits(url, /^(https:\/\/[^\s/@?#\\]+|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?)\/?$/))
      throw wrongInput('The address of the signing service must be like https://signing.example.com');
    // A line break at the end is a common mistake, and Node would print the whole key in its own error.
    if (!fits(key, /^[\x21-\x7e]+$/)) throw wrongInput('The API key is missing, or has a space or a line break in it');
    this.#url = url.replace(/\/$/, ''); this.#key = key; this.#webhook = webhook; this.#timeout = timeout;
  }

  /**
   * A link that opens the signing screens for this person, once and within a minute: { url, expiresAt }.
   * `more` can have `role`, `metadata`, `start` and `confirmEveryMinutes`, as the guide explains.
   */
  link(person, customer, more = {}) {
    return this.#withAccount(customer, () => this.call('POST', '/v1/office-sessions', { customer, body: { person, ...more } }));
  }

  /** Stores a PDF that your software made, as bytes. Keep the `id` of the answer. The same PDF with the same name is stored once. */
  uploadDocument(pdf, customer, filename = 'document.pdf') {
    return this.#withAccount(customer, async () => {
      // The service can refuse a large file before it has read it, and then the answer can get lost. So the account comes first.
      if (customer != null && !this.#known.has(customerId(customer))) await this.addCustomer(customer);
      return this.call('POST', '/v1/documents?filename=' + encodeURIComponent(filename),
        { customer, body: pdf, idempotencyKey: sha256(filename, '\0', pdf) });
    });
  }

  /**
   * Sends a document without the screens. `document` has `documentId` or `template`, `title`, `senderName` and `senderConfirmation`,
   * and `signers` are the people: { key, name, email, order }, or { role, name, email } for a template.
   * Give the same `idempotencyKey` when you try again, for example the id of your record: then it is never sent twice.
   */
  createAndSend(document, signers, customer, idempotencyKey) {
    if (!idempotencyKey) throw wrongInput('createAndSend needs an idempotency key');
    const [path, body] = document.template
      ? ['/v1/signature-requests/from-template', { ...document, people: signers }] : ['/v1/signature-requests', { ...document, signers }];
    return this.#withAccount(customer, () => this.call('POST', path, { customer, body, idempotencyKey }));
  }

  /** Where a request stands: `status`, `signers`, your `metadata` and more. */
  request(id, customer) {
    return this.call('GET', requestPath(id), { customer });
  }

  /** The finished files as bytes: { sealed, certificate, proof }. `sealed` is the signed PDF. Error `not_ready` before everybody signed. */
  async files(id, customer) {
    const files = {};
    for (const name of ['sealed', 'certificate', 'proof']) files[name] = await this.#send('GET', `${requestPath(id)}/files/${name}`, { customer });
    const { hashes } = await this.request(id, customer);
    for (const name in files)
      if (sha256(files[name]) !== hashes[name]) throw new SigningError('A file arrived damaged: ' + name, { code: 'file_damaged' });
    return files;
  }

  /** Cancels a request that is not finished. The people who were invited get the reason by email. */
  void(id, reason, customer) {
    return this.call('POST', requestPath(id) + '/void', { customer, body: { reason } });
  }

  /**
   * Makes the customer's account, or changes its name, and registers the webhook when it is missing.
   * The first `link`, `uploadDocument` or `createAndSend` for a customer does this by itself.
   */
  async addCustomer(customer) {
    await this.call('PUT', '/v1/accounts/' + encodeURIComponent(customerId(customer)), { body: { name: customer.name } });
    if (this.#webhook) await this.#registerWebhook(customer);
    this.#known.add(customerId(customer));
  }

  async #registerWebhook(customer) {
    const id = this.#webhookId(customer), url = this.#webhook.url.replace('{customer}', encodeURIComponent(id));
    const old = (await this.call('GET', '/v1/webhook-endpoints', { customer })).filter(endpoint => endpoint.url === url);
    if (old.length && await this.#hasSecret(customer)) return;
    // Registered before, but its secret was never saved, so nobody can check what it sends. With a new secret it still sends what is waiting.
    for (const endpoint of old) {
      const { secret } = await this.call('POST', `/v1/webhook-endpoints/${endpoint.id}/rotate-secret`, { customer, body: { revokePrevious: true } });
      await this.#webhook.save(id, secret);
    }
    if (old.length) return;
    const { secret } = await this.call('POST', '/v1/webhook-endpoints', { customer, body: { url, events: ENDS } });
    await this.#webhook.save(id, secret);
  }

  /** What `secrets` and `save` get. An address that fits no customer, or the same one for all, would fail without anybody noticing. */
  #webhookId(customer) {
    if (this.#webhook.url.includes('{customer}') !== (customer != null))
      throw wrongInput('The address of the webhook needs {customer} in it when you name a customer, and must not have it when you name none');
    return customer == null ? '' : customerId(customer);
  }

  /** Any other call of the HTTP API. `body` is sent as JSON, or as a PDF when it is bytes. */
  async call(method, path, options = {}) {
    const bytes = await this.#send(method, path, options);
    if (!bytes.length) return null;
    try { return JSON.parse(bytes.toString()); } catch {
      throw new SigningError('The answer is not from a signing service. Check the address.', { code: 'unexpected_answer' });
    }
  }

  async #hasSecret(customer) { return Boolean((await this.#webhook.secrets(this.#webhookId(customer)))?.length); }

  async #withAccount(customer, ask) {
    // No secret yet: a new customer, or the webhook could not be registered the last time.
    if (this.#webhook && !await this.#hasSecret(customer))
      await (customer == null ? this.#registerWebhook() : this.addCustomer(customer));
    try {
      const answer = await ask();
      if (customer != null) this.#known.add(customerId(customer));
      return answer;
    } catch (error) {
      if (customer == null || error.code !== 'account_unknown') throw error;
    }
    await this.addCustomer(customer);
    return ask();
  }

  async #send(method, path, { customer, body, idempotencyKey } = {}) {
    if (!path.startsWith('/v1/')) throw wrongInput('The path must start with /v1/');
    const pdf = body instanceof Uint8Array;
    const headers = { Authorization: 'Bearer ' + this.#key };
    if (body) headers['Content-Type'] = pdf ? 'application/pdf' : 'application/json';
    if (customer != null) headers['X-Signing-Account'] = customerId(customer);
    if (idempotencyKey !== undefined) {
      if (!fits(idempotencyKey, /^[\x21-\x7e]{1,200}$/)) throw wrongInput('An idempotency key has 1 to 200 plain letters, numbers and signs, without spaces');
      headers['Idempotency-Key'] = idempotencyKey;
    }
    // Only these can safely happen twice. A cancelled request or a second link cannot be taken back.
    const safe = method === 'GET' || method === 'PUT' || idempotencyKey !== undefined;
    for (let tries = 1; ; tries++) {
      const { status, answer, bytes } = await this.#ask(path, { method, headers, body: pdf ? body : body && JSON.stringify(body) });
      if (status === 204 || (status >= 200 && status < 300 && bytes.length)) return bytes;
      if (status >= 300 && status < 400)
        throw new SigningError('The signing service sent a redirect, which is not followed, because the key would travel along. Check the address.',
          { code: 'redirect_refused', status });
      let error;
      try { error = JSON.parse(bytes.toString()).error; } catch { /* for example a page of a proxy in front of the service */ }
      const code = typeof error?.code === 'string' ? error.code : 'unexpected_answer';
      const issues = Array.isArray(error?.issues) ? error.issues : [], requestId = answer.get('x-request-id');
      const given = answer.get('retry-after'), retryAfter = /^\d+$/.test(given ?? '') ? Number(given) : null;
      const wait = given === null ? 1 : retryAfter ?? Infinity;
      // A busy service is asked once more. When somebody pressed a button twice, the second call waits for the answer of the first.
      const most = code === 'idempotency_in_progress' ? 10 : [429, 502, 503, 504].includes(status) ? 2 : 1;
      if (!safe || tries >= most || wait > LONGEST_WAIT) {
        const words = ['The signing service answered', status, code, ...issues.map(issue => issue.path), requestId && `(request id ${requestId})`];
        throw new SigningError(words.filter(Boolean).join(' '), { code, status, issues, requestId, retryAfter });
      }
      await pause(wait * 1000);
    }
  }

  async #ask(path, options) {
    try {
      const response = await fetch(this.#url + path, { ...options, redirect: 'manual', signal: AbortSignal.timeout(this.#timeout * 1000) });
      return { status: response.status, answer: response.headers, bytes: Buffer.from(await response.arrayBuffer()) };
    } catch (error) {
      // It may have arrived all the same. Asking again is safe with the same idempotency key.
      throw new SigningError(`No complete answer from the signing service (${error.cause?.code ?? error.name})`, { code: 'no_answer' });
    }
  }
}

function customerId({ id }) {
  if (!fits(id, /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,127}$/)) throw wrongInput('A customer id has 1 to 128 letters, numbers and . _ : -');
  return String(id); // the same text everywhere, also for a number
}
function requestPath(id) {
  if (!fits(id, /^req_[a-z0-9]+$/)) throw wrongInput('This is not the id of a request');
  return '/v1/signature-requests/' + id;
}

/**
 * Checks that a webhook comes from your signing service and is not older than five minutes, and returns the event:
 * { id, type, occurredAt, data: { requestId, status, signerId, metadata } }. Otherwise it throws: answer 400 then.
 *
 * `rawBody` is the body exactly as it arrived, before anything reads it as JSON (in Express: express.raw({ type: 'application/json' })).
 * `secrets` are all secrets that you saved for this customer. The same event can arrive twice, so remember `id`.
 */
export function readWebhook(headers, rawBody, secrets, now = Date.now()) {
  if (typeof rawBody !== 'string' && !(rawBody instanceof Uint8Array)) throw new TypeError('Give readWebhook the raw body, not the JSON that was read from it');
  const refuse = (code, message) => { throw new SigningError(message, { code }); };
  const header = new Map([...(headers.entries?.() ?? Object.entries(headers))].map(([name, value]) => [name.toLowerCase(), String(value)]));
  const id = header.get('webhook-id'), time = header.get('webhook-timestamp') ?? '';
  if (!id || !/^\d{1,12}$/.test(time)) refuse('webhook_unsigned', 'This is not a webhook of the signing service');
  if (Math.abs(now / 1000 - Number(time)) > 300) refuse('webhook_old', 'The webhook is too old, or the clock of this computer is wrong');
  const given = (header.get('webhook-signature') ?? '').split(' ').map(signature => Buffer.from(signature));
  for (const secret of [secrets].flat()) {
    const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
    // Without this, a setting that is empty by mistake would be a secret that everybody knows.
    if (key.length !== 32) throw wrongInput('A webhook secret is missing or damaged');
    const right = Buffer.from('v1,' + createHmac('sha256', key).update(`${id}.${time}.`).update(rawBody).digest('base64'));
    if (given.some(signature => signature.length === right.length && timingSafeEqual(signature, right))) return JSON.parse(Buffer.from(rawBody).toString());
  }
  return refuse('webhook_signature', 'The signature of the webhook does not match');
}
