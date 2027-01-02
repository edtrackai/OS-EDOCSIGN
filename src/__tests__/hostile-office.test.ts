import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { OFFICE_ROUTES, SENDER_CONFIRMATION, SENDER_CONFIRMATION_MANY, type OfficeRequest, type OfficeRouteName, type Template } from '../contract/index.js';
import { blanks as someBlanks, generator, hostileService, spoil, values } from './hostile-fixture.js';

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
    async function session(side: typeof s.own, id: string, role?: 'manager', start?: object) {
      const { url } = await side.client.createOfficeLink({ id, name: 'Office ' + id, email: id + '@example.com' }, { ...(role ? { role } : {}), ...(start ? { start } : {}) } as never);
      const code = new URLSearchParams(new URL(url).hash.slice(1)).get('c')!;
      const { token } = await (await fetch(base + '/office/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json() as { token: string };
      s.keepPrivate(code); s.keepPrivate(token);
      return token;
    }
    async function open(side: typeof s.own, id: string, role?: 'manager') {
      const token = await session(side, id, role);
      const send = async (path: string, body: string | Uint8Array<ArrayBuffer>, type: string) => {
        const response = await fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': type, 'idempotency-key': randomUUID() }, body });
        expect(response.status).toBe(201);
        return response.json() as Promise<any>;
      };
      const document = await send('/office/documents?filename=a.pdf', new Uint8Array(s.f.bytes), 'application/pdf');
      const input = (title: string) => ({ documentId: document.id as string, title, senderName: 'Sender', message: 'Hello', expiresInDays: 5,
        signers: [{ key: 'one', name: 'Signer', email: randomUUID().slice(0, 8) + '@example.com', order: 1 }] });
      const template = (name: string, blanks = false) => ({ ...(blanks ? { blanks: someBlanks } : {}), name, documentId: document.id as string, title: name, roles: [{ key: 'one', label: 'Signer', order: 1 }],
        placement: { mode: 'fields', fields: [{ signer: 'one', type: 'signature', page: 1, x: 40, y: 60, width: 160, height: 50 }] } });
      return { token, input, template, make: (name: string, blanks = false) => send('/office/templates', JSON.stringify(template(name, blanks)), 'application/json') as Promise<Template>,
        fill: (id: string) => send('/office/requests/from-template', JSON.stringify({ template: { id, version: 1 }, people: [{ role: 'one', name: 'Signer', email: 'signer@example.com' }], senderName: 'Sender', title: 'Own title', message: '', expiresInDays: 5, values }), 'application/json') as Promise<OfficeRequest>, draft: (title: string) => send('/office/requests', JSON.stringify(input(title)), 'application/json') as Promise<OfficeRequest> };
    }
    const own = await open(s.own, 'ann'), colleague = await open(s.own, 'bob'), stranger = await open(s.other, 'ann');
    const hidden = [await colleague.draft(s.marker), await stranger.draft(s.marker)];
    let mine = await own.draft('Own title');
    // Only a manager can change templates and read their files. This session is used for nothing else, because a manager may see the colleague's drafts.
    const boss = await open(s.own, 'boss', 'manager'), otherBoss = await open(s.other, 'boss', 'manager');
    const theirs = await otherBoss.make(s.marker);
    // Nothing changes the one with blanks, so it lasts. An account can only have 200.
    const formed = await boss.make('Own template', true);
    let template = await boss.make('Own template'), filled = await own.fill(formed.id);
    // What a session was opened with is there once, so this one is opened again and again.
    const ready = () => session(s.own, 'ann', undefined, { template: { id: formed.id }, people: [{ role: 'one', name: g.pick(['Signer', '', 'x'.repeat(300)]), email: 'signer@example.com' }], values: { ...values, note: 'Note ' + g.int(1000) }, title: 'Own title' });
    let starter = await ready();
    // A table of one row, checked by this person and never sent, unless the test does it.
    const sheet = (id: string, title: string) => ({ template: { id, version: 1 }, title, message: '', senderName: 'Sender', expiresInDays: 5, remindEveryDays: null, rows: [{ people: [{ role: 'one', name: 'Signer', email: randomUUID().slice(0, 8) + '@example.com' }], values }] });
    const checked = async (token: string, id: string, title: string) => {
      const answer = await fetch(base + '/office/batches', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(sheet(id, title)) });
      expect(answer.status).toBe(200);
      return (await answer.json() as { batch: { id: string; contentSha256: string } }).batch;
    };
    const theirForm = await otherBoss.make('Form', true), hiddenBatches = [await checked(colleague.token, formed.id, s.marker), await checked(stranger.token, theirForm.id, s.marker)];
    let batch = await checked(own.token, formed.id, 'Own title');
    const managing = new Set<OfficeRouteName>(['createOfficeTemplate', 'saveOfficeTemplate', 'archiveOfficeTemplate', 'restoreOfficeTemplate', 'readOfficeDocument']);
    const body = (name: OfficeRouteName): unknown => {
      switch (name) {
        case 'startOffice': return { code: 'a'.repeat(43) };
        // A correction of a filled-in draft, which fills its PDF in again.
        case 'createOfficeDraft': if (g.chance(0.3)) return { ...own.input('Own title'), documentId: filled.documentId, replaces: filled.id, values: { ...values, note: 'Note ' + g.int(1000) } };
          if (g.chance(0.2)) return { ...own.input('Own title'), ...(g.chance(0.5) ? { documentId: g.pick([...hidden.map(each => each.documentId), theirs.documentId]) } : {}), fromStart: true };
          return { ...own.input('Own title'), ...(g.chance(0.3) ? { replaces: g.pick([mine.id, ...hidden.map(each => each.id)]) } : {}) };
        case 'saveOfficePlacement': return { revision: mine.placementRevision, placement: { mode: 'signature_page' } };
        case 'createOfficeTemplate': return boss.template('Own template', g.chance(0.5));
        case 'saveOfficeTemplate': return { ...boss.template('Own template', g.chance(0.5)), baseVersion: 1 };
        case 'createOfficeDraftFromTemplate': if (g.chance(0.5)) return { template: { id: formed.id, version: 1 }, people: [{ role: 'one', name: 'Signer', email: 'signer@example.com' }], senderName: 'Sender', title: 'Own title', message: '', expiresInDays: 5, values, ...(g.chance(0.5) ? { fromStart: true } : {}) };
          return { template: { id: g.chance(0.8) ? template.id : theirs.id, version: 1 }, people: [{ role: 'one', name: 'Signer', email: 'signer@example.com' }],
          ...(g.chance(0.3) ? { extraPeople: [{ key: 'two', name: 'Second', email: 'second@example.com' }], signaturePage: g.chance(0.7) } : {}), senderName: 'Sender', title: 'Own title', message: '', expiresInDays: 5 };
        case 'sendOfficeRequest': return { documentSha256: mine.hashes.presented, placementRevision: mine.placementRevision, confirmation, ...(g.chance(0.5) ? { remindEveryDays: 3 } : {}) };
        case 'changeOfficeReminders': return { everyDays: g.chance(0.3) ? null : 3 };
        case 'voidOfficeRequest': return { reason: 'No longer needed', ...(g.chance(0.5) ? { onlyDraft: g.chance(0.5) } : {}) };
        case 'checkOfficeBatch': return sheet(g.chance(0.8) ? formed.id : theirForm.id, 'Own title');
        case 'sendOfficeBatch': return { contentSha256: batch.contentSha256, confirmation: { ...confirmation, version: SENDER_CONFIRMATION_MANY.version } };
        case 'continueOfficeBatch': return { evenIfSentBefore: g.chance(0.5), confirmation: { ...confirmation, version: SENDER_CONFIRMATION_MANY.version } };
        default: return undefined;
      }
    };
    for (let n = 0; n < count; n++) {
      if (n % 40 === 0) { await s.forgetLimits(); mine = await own.draft('Own title'); template = await boss.make('Own template'); filled = await own.fill(formed.id); batch = await checked(own.token, formed.id, 'Own title'); }
      if (n % 20 === 0) starter = await ready();
      const name = n < names.length * 2 ? names[n % names.length]! : g.pick(names);
      // Each route gets one call that is right before the others, so that none is only ever refused.
      const route = OFFICE_ROUTES[name], plain = n < names.length;
      // An earlier route may have corrected or changed the draft.
      if (plain && name === 'sendOfficeRequest') mine = await own.draft('Own title');
      // Ending the session would end the test, so that route is only called with somebody else's wrong token.
      const token = name === 'endOffice' ? 'ost_' + 'b'.repeat(43) : plain || g.chance(0.95) ? name === 'openOfficeStart' || name === 'createOfficeDraftFromTemplate' ? starter : managing.has(name) && (plain || g.chance(0.9)) ? boss.token : own.token : g.pick(['', s.own.apiKey, 'ost_' + 'a'.repeat(43), own.token + 'a']);
      const foreign = !plain && g.chance(0.3), about = route.path.includes(':templateId') ? [theirs.id, template.id] : route.path.includes(':documentId') ? [theirs.documentId, template.documentId] : route.path.includes(':batchId') ? [g.pick(hiddenBatches).id, batch.id] : [g.pick(hidden).id, mine.id];
      const target = foreign ? about[0]! : plain || g.chance(0.9) ? about[1]! : encodeURIComponent(g.pick(['%', '../x', 'req_' + 'z'.repeat(26), '\u0000']));
      let path = route.path.replace(/:(requestId|templateId|documentId|batchId)/, () => target).replace(':row', plain ? '1' : g.pick(['1', '2', '0', '-1', 'x', '9999'])).replace(':file', plain ? 'original' : g.pick(['original', 'presented', 'sealed', 'proof', 'other']));
      if (name === 'listOfficeRequests' && g.chance(0.5)) path += g.pick(['?limit=100', '?limit=0', '?status=draft', '?status=x', '?cursor=a.b', '?cursor=' + 'a'.repeat(43) + '.' + 'b'.repeat(43), '?ownerId=bob', '?limit=1&limit=2']);
      const headers: Record<string, string> = { 'x-forwarded-for': [1, 2, 3, 4].map(() => 1 + g.int(250)).join('.'), authorization: 'Bearer ' + token, 'idempotency-key': 'k' + g.int(1e9) };
      if (name === 'openOfficeStart' && (plain || g.chance(0.7))) delete headers['idempotency-key'];
      const valid = body(name), good = plain || g.chance(0.5);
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
    for (const name of ['openOfficeStart', 'listOfficeTemplates', 'getOfficeTemplate', 'createOfficeTemplate', 'saveOfficeTemplate', 'archiveOfficeTemplate', 'restoreOfficeTemplate', 'createOfficeDraftFromTemplate', 'readOfficeDocument', 'checkOfficeBatch', 'listOfficeBatches', 'getOfficeBatch', 'readOfficeBatchDocument', 'sendOfficeBatch', 'stopOfficeBatch', 'openOffice', 'officeLogo', 'uploadOfficeDocument', 'createOfficeDraft', 'listOfficeRequests', 'getOfficeRequest', 'openOfficePlacement', 'saveOfficePlacement', 'sendOfficeRequest', 'changeOfficeReminders', 'listOfficeEvidence', 'readOfficeFile'])
      expect(succeeded.has(name), name + ' never succeeded, so it was hardly tested').toBe(true);
    await s.stillWorks();
    expect(s.f.logs.filter(line => line.includes('unexpected_http_error'))).toEqual([]);
  } finally { await s.close(); }
}, count>240?480_000:55_000);
