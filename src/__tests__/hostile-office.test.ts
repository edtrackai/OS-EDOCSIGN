import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { OFFICE_ROUTES, SENDER_CONFIRMATION, type OfficeRequest, type OfficeRouteName } from '../contract/index.js';
import { generator, hostileService, spoil } from './hostile-fixture.js';

const seed=Number(process.env.HOSTILE_SEED??2);
const count=Number(process.env.HOSTILE_COUNT??240);
if(!Number.isSafeInteger(seed)||!Number.isSafeInteger(count)||count<1||count>3000)throw new Error('Invalid generated test seed or count');

it.skipIf(!databaseUrl)('a sender’s session survives generated requests, and never shows a colleague’s or another company’s records', async () => {
  console.log('Generated requests', JSON.stringify({seed,count,kind:'office'}));
  const s = await hostileService(), g = generator(seed), base = s.f.config.baseUrl;
  const confirmation = { version: SENDER_CONFIRMATION.version, accepted: true };
  const names = Object.keys(OFFICE_ROUTES) as OfficeRouteName[];
  const succeeded = new Set<string>();
  try {
    async function open(side: typeof s.own, id: string) {
      const { url } = await side.client.createOfficeLink({ id, name: 'Office ' + id, email: id + '@example.com' });
      const code = new URLSearchParams(new URL(url).hash.slice(1)).get('c')!;
      const { token } = await (await fetch(base + '/office/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json() as { token: string };
      s.keepPrivate(code); s.keepPrivate(token);
      const send = async (path: string, body: string | Uint8Array<ArrayBuffer>, type: string) => {
        const response = await fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': type, 'idempotency-key': randomUUID() }, body });
        expect(response.status).toBe(201);
        return response.json() as Promise<any>;
      };
      const document = await send('/office/documents?filename=a.pdf', new Uint8Array(s.f.bytes), 'application/pdf');
      const input = (title: string) => ({ documentId: document.id as string, title, senderName: 'Sender', message: 'Hello', expiresInDays: 5,
        signers: [{ key: 'one', name: 'Signer', email: randomUUID().slice(0, 8) + '@example.com', order: 1 }] });
      return { token, input, draft: (title: string) => send('/office/requests', JSON.stringify(input(title)), 'application/json') as Promise<OfficeRequest> };
    }
    const own = await open(s.own, 'ann'), colleague = await open(s.own, 'bob'), stranger = await open(s.other, 'ann');
    const hidden = [await colleague.draft(s.marker), await stranger.draft(s.marker)];
    let mine = await own.draft('Own title');
    const body = (name: OfficeRouteName): unknown => {
      switch (name) {
        case 'startOffice': return { code: 'a'.repeat(43) };
        case 'createOfficeDraft': return { ...own.input('Own title'), ...(g.chance(0.3) ? { replaces: g.pick([mine.id, ...hidden.map(each => each.id)]) } : {}) };
        case 'saveOfficePlacement': return { revision: mine.placementRevision, placement: { mode: 'signature_page' } };
        case 'sendOfficeRequest': return { documentSha256: mine.hashes.presented, placementRevision: mine.placementRevision, confirmation };
        case 'voidOfficeRequest': return { reason: 'No longer needed', ...(g.chance(0.5) ? { onlyDraft: g.chance(0.5) } : {}) };
        default: return undefined;
      }
    };
    for (let n = 0; n < count; n++) {
      if (n % 40 === 0) { await s.forgetLimits(); mine = await own.draft('Own title'); }
      const name = n < names.length * 2 ? names[n % names.length]! : g.pick(names);
      const route = OFFICE_ROUTES[name];
      // Ending the session would end the test, so that route is only called with somebody else's wrong token.
      const token = name === 'endOffice' ? 'ost_' + 'b'.repeat(43) : g.chance(0.95) ? own.token : g.pick(['', s.own.apiKey, 'ost_' + 'a'.repeat(43), own.token + 'a']);
      const foreign = g.chance(0.3), target = foreign ? g.pick(hidden).id : g.chance(0.9) ? mine.id : encodeURIComponent(g.pick(['%', '../x', 'req_' + 'z'.repeat(26), '\u0000']));
      let path = route.path.replace(':requestId', target).replace(':file', g.pick(['original', 'presented', 'sealed', 'proof', 'other']));
      if (name === 'listOfficeRequests' && g.chance(0.5)) path += g.pick(['?limit=100', '?limit=0', '?status=draft', '?status=x', '?cursor=a.b', '?cursor=' + 'a'.repeat(43) + '.' + 'b'.repeat(43), '?ownerId=bob', '?limit=1&limit=2']);
      const headers: Record<string, string> = { 'x-forwarded-for': [1, 2, 3, 4].map(() => 1 + g.int(250)).join('.'), authorization: 'Bearer ' + token, 'idempotency-key': 'k' + g.int(1e9) };
      const valid = body(name), good = n < names.length || g.chance(0.5);
      let sent: string | Uint8Array | undefined;
      if (name === 'uploadOfficeDocument') { sent = good ? s.f.bytes : Buffer.from(s.f.bytes).subarray(0, g.int(s.f.bytes.length)); headers['content-type'] = 'application/pdf'; }
      else if (valid !== undefined) {
        sent = JSON.stringify(good ? valid : spoil(g, foreign ? { ...valid as object, documentId: g.pick(hidden).documentId } : valid)) ?? '';
        headers['content-type'] = g.chance(0.97) ? 'application/json' : 'text/plain';
      }
      if (sent !== undefined) headers['content-length'] = String(Buffer.byteLength(sent));
      const what = `seed ${seed} case ${n} ${name} ${path}`;
      const answer = await s.call(route.method, path, headers, sent);
      // Refuses a server error, an undocumented error shape, and any title, token or code that is not theirs.
      s.check(answer, what);
      if (foreign && path.includes(target)) expect(answer.status, what).toBeGreaterThanOrEqual(400);
      if (answer.status < 300) succeeded.add(name);
    }
    console.log('hostile office requests', JSON.stringify({ seed, sent: count, succeeded: [...succeeded].sort() }));
    for (const name of ['openOffice', 'uploadOfficeDocument', 'createOfficeDraft', 'listOfficeRequests', 'getOfficeRequest', 'openOfficePlacement', 'saveOfficePlacement', 'sendOfficeRequest', 'listOfficeEvidence', 'readOfficeFile'])
      expect(succeeded.has(name), name + ' never succeeded, so it was hardly tested').toBe(true);
    await s.stillWorks();
    expect(s.f.logs.filter(line => line.includes('unexpected_http_error'))).toEqual([]);
  } finally { await s.close(); }
}, count>240?480_000:55_000);
