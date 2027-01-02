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
const unexpected = () => new SigningError('The answer is not from a signing service. Check the address.', { code: 'unexpected_answer' });
/** Without line breaks and control signs, so that nobody can write lines of their own into your log. */
const oneLine = text => text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ');
const wrongInput = message => new SigningError(message, { code: 'wrong_input' });

export class Signing {
  #url; #key; #webhook; #timeout; #turns = new Map();

  /**
   * `webhook` is optional. Every customer then gets a webhook at the address `webhook.url`, in which `{customer}` stands for
   * the customer's id, with a secret of its own. The service shows a secret only once, so your software keeps them:
   *   webhook: { url: 'https://app.example.com/signing-webhook/{customer}',
   *              secrets: async customerId => [...],            // all that you saved for this customer, or an empty list
   *              save: async (customerId, secret) => { ... } }  // add it to that list, and keep the earlier ones
   * When your key belongs to one single account and you leave out the customer, leave {customer} out of the address too. The customer's id is then an empty text.
   * When a webhook cannot be registered, the link fails with that error, on purpose: otherwise nobody would notice that no
   * webhook ever comes. The error 403 `insufficient_scope` then means that the key has no `webhooks:manage`.
   * Two processes that make a customer at the same moment can register two webhooks. Every event then comes twice, with the same id.
   *
   * `timeout` is the longest time for one call, in seconds. Normally 10, and 60 for an upload and for each finished file.
   */
  constructor({ url, key, webhook, timeout }) {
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
  async link(person, customer, more = {}) {
    const link = await this.#withAccount(customer, () => this.call('POST', '/v1/office-sessions', { customer, body: { ...more, person } }));
    if (!link?.url) throw unexpected();
    return link;
  }

  /** Stores a PDF that your software made, as bytes. Keep the `id` of the answer. The same PDF with the same name is stored once.
   * It can take 60 seconds, or your `timeout`. */
  async uploadDocument(pdf, customer, filename = 'document.pdf') {
    if (!(pdf instanceof Uint8Array)) throw wrongInput('The PDF must be bytes');
    return this.#withAccount(customer, () => this.call('POST', '/v1/documents?filename=' + encodeURIComponent(filename),
      { customer, body: pdf, idempotencyKey: sha256(filename, '\0', pdf) }));
  }

  /**
   * Sends a document without the screens. `document` has `documentId` or `template`, `title`, `senderName` and `senderConfirmation`,
   * and `signers` are the people: { key, name, email, order }, or { role, name, email } for a template.
   * With the same `idempotencyKey`, for example the id of your record, a request is made once, also when you try again.
   * This works for 30 days. To send again on purpose, also after you cancelled it, give a new key.
   */
  async createAndSend(document, signers, customer, idempotencyKey) {
    if (!idempotencyKey) throw wrongInput('createAndSend needs an idempotency key');
    const [path, body] = document.template
      ? ['/v1/signature-requests/from-template', { ...document, people: signers }] : ['/v1/signature-requests', { ...document, signers }];
    return this.#withAccount(customer, () => this.call('POST', path, { customer, body, idempotencyKey }));
  }

  /** Where a request stands: `status`, `signers`, your `metadata` and more. */
  async request(id, customer) {
    return this.call('GET', requestPath(id), { customer });
  }

  /** The finished files as bytes: { sealed, certificate, proof }. `sealed` is the signed PDF. Error `not_ready` before everybody signed.
   * Each of them can take 60 seconds, or your `timeout`. */
  async files(id, customer) {
    const files = {};
    for (const name of ['sealed', 'certificate', 'proof']) files[name] = await this.#send('GET', `${requestPath(id)}/files/${name}`, { customer });
    const hashes = (await this.request(id, customer))?.hashes;
    for (const name in files)
      if (sha256(files[name]) !== hashes?.[name]) throw new SigningError('A file arrived damaged: ' + name, { code: 'file_damaged' });
    return files;
  }

  /** Cancels a request that is not finished. The people who were invited get the reason by email. */
  async void(id, reason, customer) {
    return this.call('POST', requestPath(id) + '/void', { customer, body: { reason } });
  }

  /**
   * Makes the customer's account, or changes its name, and registers the webhook when it is missing.
   * The first `link`, `uploadDocument` or `createAndSend` for a customer does this by itself.
   */
  async addCustomer(customer) {
    if (!customer.name) throw wrongInput('The name of the customer is needed to make its account: { id, name }');
    await this.call('PUT', '/v1/accounts/' + encodeURIComponent(customerId(customer)), { body: { name: customer.name } });
    if (this.#webhook) await this.#registerWebhook(customer);
  }

  /** One at a time for a customer: two first links at the same moment would otherwise register two. */
  async #registerWebhook(customer) {
    const id = this.#webhookId(customer);
    const turn = (this.#turns.get(id) ?? Promise.resolve()).catch(() => {}).then(() => this.#registerNow(id, customer));
    this.#turns.set(id, turn);
    try { await turn; } finally { if (this.#turns.get(id) === turn) this.#turns.delete(id); }
  }

  async #registerNow(id, customer) {
    const url = this.#webhook.url.replace('{customer}', encodeURIComponent(id));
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

  /** Any other call of the HTTP API. `body` is sent as JSON, or as it is when it is bytes: a PDF, or a PNG for a logo. */
  async call(method, path, options = {}) {
    const bytes = await this.#send(method, path, options);
    if (!bytes.length) return null;
    let answer;
    try { answer = JSON.parse(bytes.toString()); } catch { /* refused below */ }
    if (!answer || typeof answer !== 'object') throw unexpected();
    return answer;
  }

  async #hasSecret(customer) { return Boolean((await this.#webhook.secrets(this.#webhookId(customer)))?.length); }

  async #withAccount(customer, ask) {
    // No secret yet: a new customer, or the webhook could not be registered the last time.
    if (this.#webhook && !await this.#hasSecret(customer))
      await (customer == null ? this.#registerWebhook() : this.addCustomer(customer));
    try { return await ask(); } catch (error) {
      if (customer == null || error.code !== 'account_unknown') throw error;
    }
    await this.addCustomer(customer);
    return ask();
  }

  async #send(method, path, { customer, body, idempotencyKey } = {}) {
    if (!fits(method, /^[A-Z]{1,10}$/) || !fits(path, /^\/v1\/[\x21-\x7e]*$/))
      throw wrongInput('The method must be like GET, and the path must start with /v1/ and have no spaces');
    const file = body instanceof Uint8Array, png = file && body[0] === 0x89;
    const headers = { Authorization: 'Bearer ' + this.#key };
    if (body) headers['Content-Type'] = png ? 'image/png' : file ? 'application/pdf' : 'application/json';
    if (customer != null) headers['X-Signing-Account'] = customerId(customer);
    if (idempotencyKey !== undefined) {
      if (!fits(idempotencyKey, /^[\x21-\x7e]{1,200}$/)) throw wrongInput('An idempotency key has 1 to 200 plain letters, numbers and signs, without spaces');
      headers['Idempotency-Key'] = idempotencyKey;
    }
    const timeout = this.#timeout ?? (file || path.includes('/files/') ? 60 : 10);
    // Only these can safely happen twice. A cancelled request or a second link cannot be taken back.
    const safe = method === 'GET' || method === 'PUT' || idempotencyKey !== undefined;
    for (let tries = 1; ; tries++) {
      const { status, answer, bytes } = await this.#ask(path, timeout, { method, headers, body: file ? body : body && JSON.stringify(body) });
      if (status === 204 || (status >= 200 && status < 300 && bytes.length)) return bytes;
      if (status >= 300 && status < 400)
        throw new SigningError('The signing service sent a redirect, which is not followed, because the key would travel along. Check the address.',
          { code: 'redirect_refused', status });
      let error;
      try { error = JSON.parse(bytes.toString()).error; } catch { /* for example a page of a proxy in front of the service */ }
      const code = typeof error?.code === 'string' ? error.code : 'unexpected_answer';
      const issues = Array.isArray(error?.issues) ? error.issues.filter(issue => issue?.path) : [], requestId = answer.get('x-request-id');
      const given = answer.get('retry-after'), retryAfter = /^\d+$/.test(given ?? '') ? Number(given) : null;
      const wait = given === null ? 1 : retryAfter ?? Infinity;
      // A busy service is asked once more. When somebody pressed a button twice, the second call waits for the answer of the first.
      const most = code === 'idempotency_in_progress' ? 10 : [429, 502, 503, 504].includes(status) ? 2 : 1;
      if (!safe || tries >= most || wait > LONGEST_WAIT) {
        // The service has one fixed sentence for each code, with no names in it. Something in between could repeat what it was sent.
        const said = typeof error?.code === 'string' && typeof error.message === 'string' && !error.message.includes(this.#key) ? error.message : '';
        const words = ['The signing service answered', status, code, ...issues.map(issue => issue.path), requestId && `(request id ${requestId})`];
        throw new SigningError(oneLine(words.filter(Boolean).join(' ') + (said && ': ' + [...said].slice(0, 300).join(''))), { code, status, issues, requestId, retryAfter });
      }
      await pause(wait * 1000);
    }
  }

  async #ask(path, timeout, options) {
    try {
      const response = await fetch(this.#url + path, { ...options, redirect: 'manual', signal: AbortSignal.timeout(timeout * 1000) });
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
    // Without this, a setting that is empty by mistake would be a secret that everybody knows.
    if (!fits(secret, /^whsec_[A-Za-z0-9+/]{43}=$/)) throw wrongInput('A webhook secret is missing or damaged');
    const key = Buffer.from(secret.slice(6), 'base64');
    const right = Buffer.from('v1,' + createHmac('sha256', key).update(`${id}.${time}.`).update(rawBody).digest('base64'));
    if (given.some(signature => signature.length === right.length && timingSafeEqual(signature, right))) return JSON.parse(Buffer.from(rawBody).toString());
  }
  return refuse('webhook_signature', 'The signature of the webhook does not match');
}
