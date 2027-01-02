import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import type { EmailMessage } from '../../contract/index.js';
import { createLogger } from '../../config/logger.js';
import { realIds } from '../../lifecycle/index.js';
import { createOfficeSessionService } from '../../office/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { createSignInService } from '../index.js';
import { createChallenges } from '../passkeys.js';
import { softDevice, type Faults } from './device.js';
import { memberFixture, server } from './fixture.js';

const MINUTE = 60_000, HOUR = 60 * MINUTE, baseUrl = 'https://signing.example.com', email = 'ada@example.com', from = { ip: '192.0.2.7', userAgent: 'Test' };
const refused = { code: 'device_refused' }, setup_refused = { code: 'setup_refused' }, ended = { code: 'office_session_ended' };

async function setup() {
  const f = await memberFixture(), mail: EmailMessage[] = [];
  const service = createSignInService({ store: f.db.store, clock: f.clock, ids: realIds, logger: createLogger(() => {}), linkKey: f.linkKey, baseUrl, mailer: { async send(message) { mail.push(message); } } });
  const a = await f.account('Example Ltd'), manager = (address = email, account = a, name = 'Ada') => f.members.add(account, { name, email: address, role: 'manager' }, server);
  const office = createOfficeSessionService({ store: f.db.store, clock: f.clock, ids: realIds, baseUrl, signIn: true, looks: { dress: async (_account: string, view: unknown) => view } as never, checkStart: () => { throw new Error('Not used'); } });
  const mailed = async (address = email) => { const before = mail.length; await service.ask(address); return /^[0-9A-Z]{5}-[0-9A-Z]{5}$/m.exec(mail.slice(before).filter(({ to }) => to.email === address).map(message => message.text).join('\n'))?.[0]; };
  const byEmail = async (address = email) => service.enter(address, (await mailed(address))!);
  /** From nothing to a device that works. */
  const ready = async (address = email, account = a, name = 'Ada') => {
    const { memberId, setupCode } = await manager(address, account, name), at = await byEmail(address), device = softDevice(baseUrl);
    const { token, told } = await service.saveDevice(at, device.create(await service.startDevice(at, setupCode!)), setupCode!, from);
    await told;
    return { memberId, setupCode: setupCode!, device, at: (await service.find(token!))! };
  };
  return { ...f, service, office, mail, a, manager, mailed, byEmail, ready };
}

test.skipIf(!databaseUrl)('the email code of a manager opens nothing but the page for the first device, and only for ten minutes', async () => {
  const f = await setup();
  try {
    const { memberId, setupCode } = await f.manager(), at = await f.byEmail(), device = softDevice(baseUrl);
    expect(at.stage).toBe('set_up');
    expect(await f.service.needsDevice(at)).toBe(true);
    await expect(f.office.openFor(at)).rejects.toMatchObject(ended);
    await expect(f.service.startConfirmation(at)).rejects.toMatchObject(ended);
    // Without the setup code there is not even a question for the device.
    for (const wrong of [undefined, '', 'nothing']) await expect(f.service.startDevice(at, wrong)).rejects.toMatchObject(setup_refused);
    const options = await f.service.startDevice(at, setupCode!);
    expect(options).toMatchObject({ rp: { id: 'signing.example.com', name: 'Example Ltd' }, user: { id: Buffer.from(memberId).toString('base64url'), name: 'ada@example.com (Example Ltd)', displayName: 'Ada' }, existing: [] });
    await expect(f.service.saveDevice(at, device.create(options), undefined, from)).rejects.toMatchObject(setup_refused);
    f.advance(10 * MINUTE);
    expect(await f.service.needsDevice(at)).toBe(false);
    await expect(f.service.startDevice(at, setupCode!)).rejects.toMatchObject(ended);
    // A sender has nothing to set up.
    await f.members.add(f.a, { name: 'Sen', email: 'sen@example.com', role: 'sender' }, server);
    const sender = await f.byEmail('sen@example.com');
    await expect(f.service.startDevice(sender, setupCode!)).rejects.toMatchObject({ code: 'insufficient_scope' });
  } finally { await f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('a setup code works once, for 24 hours, and not after five wrong tries', async () => {
  const f = await setup();
  try {
    // Five wrong ones, from two sign-ins together. They count although each of them was refused.
    const one = await f.manager(), first = await f.byEmail();
    for (let n = 0; n < 4; n++) await expect(f.service.startDevice(first, 'AAAAA-AAAA' + n)).rejects.toMatchObject(setup_refused);
    await f.service.startDevice(first, one.setupCode!.toLowerCase());
    const second = await f.byEmail();
    await expect(f.service.startDevice(second, 'AAAAA-AAAA9')).rejects.toMatchObject(setup_refused);
    for (const at of [first, second]) await expect(f.service.startDevice(at, one.setupCode!)).rejects.toMatchObject(setup_refused);

    // Too old. And nobody else's works.
    const ben = await f.manager('ben@example.com'), cy = await f.manager('cy@example.com');
    let bens = await f.byEmail('ben@example.com');
    await expect(f.service.startDevice(bens, cy.setupCode!)).rejects.toMatchObject(setup_refused);
    f.advance(24 * HOUR - 1000); bens = await f.byEmail('ben@example.com');
    await f.service.startDevice(bens, ben.setupCode!);
    f.advance(1000);
    await expect(f.service.startDevice(bens, ben.setupCode!)).rejects.toMatchObject(setup_refused);

    // Two devices at the same moment: one of them gets in, every time.
    for (let round = 0; round < 5; round++) {
      const address = `d${round}@example.com`, { setupCode, memberId } = await f.manager(address), left = await f.byEmail(address), right = await f.byEmail(address);
      const answers = await Promise.all([left, right].map(async at => ({ at, credential: softDevice(baseUrl).create(await f.service.startDevice(at, setupCode!)) })));
      const tries = await Promise.allSettled(answers.map(({ at, credential }) => f.service.saveDevice(at, credential, setupCode!, from)));
      expect(tries.map(({ status }) => status).sort(), String(round)).toEqual(['fulfilled', 'rejected']);
      expect((await f.members.list(f.a)).find(({ id }) => id === memberId)!.devices).toBe(1);
      for (const at of [left, right]) expect(await f.service.needsDevice(at)).toBe(false);
    }
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a saved device signs in, is written down, and everybody who manages the account is told', async () => {
  const f = await setup();
  try {
    await f.ready('boss@example.com', f.a, 'Boss');
    f.mail.length = 0;
    const ada = await f.ready();
    const told = f.mail.filter(({ messageId }) => messageId.startsWith('device-set-up.'));
    expect(told.map(({ to }) => to.email).sort()).toEqual([email, 'boss@example.com']);
    for (const { text, to } of told) expect(text).toBe('Hello ' + to.name + ',\n\nA device was set up to sign in as Ada, manager of Example Ltd, at https://signing.example.com.\nIf this was not Ada, remove this person now under People, or ask whoever runs the server.\n');
    const changes = (await f.admin.query("SELECT data FROM esign.member_changes WHERE data->>'action'='device_set_up' AND data->'member'->>'id'=$1", [ada.memberId])).rows.map(({ data }) => data);
    // The setup code is gone, and not only past its use.
    expect((await f.admin.query("SELECT data->'setup' AS setup FROM esign.members WHERE id=$1", [ada.memberId])).rows).toEqual([{ setup: null }]);
    expect(changes).toEqual([expect.objectContaining({ member: { id: ada.memberId, name: 'Ada', email, role: 'manager' }, by: { id: ada.memberId, name: 'Ada', email }, ip: '192.0.2.7', userAgent: 'Test' })]);
    expect((await f.office.openFor(ada.at)).view).toMatchObject({ role: 'manager', person: { id: ada.memberId } });
    // Without an address and without an email. The two limits of time are the same as for everybody.
    const browser = 'b1', { token } = await f.service.enterWithDevice(browser, ada.device.get(f.service.startWithDevice(browser)));
    const at = (await f.service.find(token))!;
    expect(at.accountId).toBe(f.a);
    await f.office.openFor(at);
    f.advance(2 * HOUR);
    await expect(f.office.openFor(at)).rejects.toMatchObject(ended);
    // From now on a mailbox gets no code.
    expect(await f.mailed()).toBeUndefined();

    // The same address in two companies: each device opens its own, and the names on the device differ.
    const b = await f.account('Other Ltd'), other = await f.ready(email, b);
    const entered = await f.service.enterWithDevice(browser, other.device.get(f.service.startWithDevice(browser)));
    expect((await f.service.find(entered.token))!.accountId).toBe(b);
  } finally { await f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('the answer of a device works once, in the browser that asked, for this page, and only when the device checked who is there', async () => {
  const f = await setup();
  try {
    const ada = await f.ready(), ben = await f.ready('ben@example.com', f.a, 'Ben'), browser = 'browser-1';
    const start = () => f.service.startWithDevice(browser), enter = (credential: ReturnType<typeof ada.device.get>, by = browser) => f.service.enterWithDevice(by, credential);
    const good = ada.device.get(start());
    await enter(good);
    await expect(enter(good)).rejects.toMatchObject(refused);
    // Without a name from the device too. The older kind of key leaves it out.
    await enter(ada.device.get(start(), { user: null }));
    for (let round = 0; round < 5; round++) {
      const same = ada.device.get(start());
      expect((await Promise.allSettled([enter(same), enter(same), enter(same)])).filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    }
    const stranger = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, others = createChallenges(randomBytes(32));
    const cases: Record<string, Faults> = {
      'kind of answer': { type: 'webauthn.create' }, 'other website': { origin: 'https://signing.example.com.evil.example' }, 'no https': { origin: 'http://signing.example.com' }, 'neighbour': { origin: 'https://app.example.com' },
      'host name': { host: 'example.com' }, 'nobody there': { flags: 0x04 }, 'person not checked': { flags: 0x01 }, 'inside another page': { crossOrigin: true }, 'inside, other spelling': { crossOrigin: 'true' },
      'other key': { sign: stranger }, 'other person': { user: Buffer.from(ben.memberId).toString('base64url') }, 'device of a colleague': { id: ben.device.id }, 'unknown device': { id: randomBytes(32).toString('base64url') },
      'challenge of somebody else': { challenge: others.make('enter x', f.clock.now().getTime()) }, 'no challenge': { change: ({ challenge: _challenge, ...rest }) => rest }, 'empty challenge': { challenge: '' }, 'not an object': { change: () => null },
      'changed time': { challenge: (() => { const bytes = Buffer.from(start().challenge, 'base64url'); bytes[20]!++; return bytes.toString('base64url'); })() },
    };
    for (const [name, faults] of Object.entries(cases)) await expect(enter(ada.device.get(start(), faults)), name).rejects.toMatchObject(refused);
    await expect(enter(ada.device.get(start()), 'browser-2')).rejects.toMatchObject(refused);
    const late = ada.device.get(start());
    f.advance(5 * MINUTE);
    await expect(enter(late)).rejects.toMatchObject(refused);
    // For another purpose: to confirm, or to add a device.
    await expect(enter(ada.device.get(await f.service.startConfirmation(ada.at)))).rejects.toMatchObject(refused);
    await expect(enter(ada.device.get(await f.service.startDevice(ada.at)))).rejects.toMatchObject(refused);
    // Refused answers used nothing up.
    await enter(ada.device.get(start()));
    // Taken away, and then the whole person.
    await f.members.newDevice(f.a, ada.memberId, server);
    await expect(enter(ada.device.get(start()))).rejects.toMatchObject(refused);
    await f.ready('cy@example.com', f.a, 'Cy');
    await f.members.remove(f.a, ben.memberId, server);
    await expect(enter(ben.device.get(start()))).rejects.toMatchObject(refused);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a new device is taken only as this page asked for it', async () => {
  const f = await setup();
  try {
    const { setupCode } = await f.manager(), at = await f.byEmail();
    const save = async (faults: Faults, device = softDevice(baseUrl)) => f.service.saveDevice(at, device.create(await f.service.startDevice(at, setupCode!), faults), setupCode!, from);
    const cases: Record<string, Faults> = { 'kind of answer': { type: 'webauthn.get' }, 'other website': { origin: 'https://evil.example' }, 'host name': { host: 'example.com' }, 'nobody there': { flags: 0x44 }, 'person not checked': { flags: 0x41 },
      'no key in it': { flags: 0x05 }, 'inside another page': { crossOrigin: true }, 'other id': { id: randomBytes(32).toString('base64url') }, 'challenge for signing in': { challenge: f.service.startWithDevice('b').challenge } };
    for (const [name, faults] of Object.entries(cases)) await expect(save(faults), name).rejects.toMatchObject(refused);
    for (const kind of ['weak', 'other'] as const) await expect(save({}, softDevice(baseUrl, kind)), kind).rejects.toMatchObject(refused);
    const late = softDevice(baseUrl).create(await f.service.startDevice(at, setupCode!));
    f.advance(5 * MINUTE);
    await expect(f.service.saveDevice(at, late, setupCode!, from)).rejects.toMatchObject(refused);
    await (await save({}, softDevice(baseUrl, 'rsa'))).told;
  } finally { await f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('a further device needs a confirmation that is not older than ten minutes, by a device of the same person', async () => {
  const f = await setup();
  try {
    const ada = await f.ready(), ben = await f.ready('ben@example.com', f.a, 'Ben'), second = softDevice(baseUrl), opened = await f.office.openFor(ada.at);
    f.advance(10 * MINUTE);
    await expect(f.service.startDevice(ada.at)).rejects.toMatchObject({ code: 'confirmation_required' });
    const question = await f.service.startConfirmation(ada.at);
    expect(question.credentials).toEqual([ada.device.id]);
    // The colleague at the next desk, and an answer for another sign-in.
    await expect(f.service.confirm(ada.at, ben.device.get(question))).rejects.toMatchObject(refused);
    await expect(f.service.confirm(ada.at, ada.device.get(await f.service.startConfirmation(ben.at)))).rejects.toMatchObject(refused);
    await expect(f.service.startDevice(ada.at)).rejects.toMatchObject({ code: 'confirmation_required' });
    await f.service.confirm(ada.at, ada.device.get(await f.service.startConfirmation(ada.at)));
    const options = await f.service.startDevice(ada.at);
    expect(options.existing).toEqual([ada.device.id]);
    const saved = await f.service.saveDevice(ada.at, second.create(options), undefined, from);
    await saved.told;
    // The page that is open goes on, and so does its sign-in.
    expect(saved.token).toBeNull();
    expect(await f.office.authenticate(opened.token)).not.toBeNull();
    for (const device of [ada.device, second]) await f.service.enterWithDevice('b', device.get(f.service.startWithDevice('b')));
    // The same device twice.
    await expect(f.service.saveDevice(ada.at, second.create(await f.service.startDevice(ada.at)), undefined, from)).rejects.toMatchObject(refused);
    for (let n = 2; n < 10; n++) await (await f.service.saveDevice(ada.at, softDevice(baseUrl).create(await f.service.startDevice(ada.at)), undefined, from)).told;
    await expect(f.service.startDevice(ada.at)).rejects.toMatchObject({ code: 'device_limit' });
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('many people can set up a device at the same moment', async () => {
  const f = await setup();
  try {
    const all = await Promise.all(Array.from({ length: 30 }, async (_, n) => {
      const account = await f.account('Company ' + n), address = `m${n}@example.com`, { setupCode } = await f.manager(address, account), at = await f.byEmail(address);
      return { at, setupCode: setupCode!, credential: softDevice(baseUrl).create(await f.service.startDevice(at, setupCode!)) };
    }));
    const saved = await Promise.all(all.map(({ at, credential, setupCode }) => f.service.saveDevice(at, credential, setupCode, from)));
    await Promise.all(saved.map(({ told }) => told));
    expect(saved).toHaveLength(30);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('one question saves one device, a device of another company confirms nothing, and a code from before another role is worth nothing', async () => {
  const f = await setup();
  try {
    const ada = await f.ready(), other = await f.account('Other Ltd'), there = await f.ready('ada@other.example', other);
    const devices = async () => (await f.members.list(f.a)).find(({ id }) => id === ada.memberId)!.devices;
    // Two devices answer the same question, one after the other.
    const options = await f.service.startDevice(ada.at);
    await (await f.service.saveDevice(ada.at, softDevice(baseUrl).create(options), undefined, from)).told;
    await expect(f.service.saveDevice(ada.at, softDevice(baseUrl).create(options), undefined, from)).rejects.toMatchObject(refused);
    expect(await devices()).toBe(2);

    f.advance(11 * MINUTE);
    const question = await f.service.startConfirmation(ada.at);
    await expect(f.service.confirm(ada.at, { ...there.device.get(question), userHandle: null })).rejects.toMatchObject(refused);
    await expect(f.service.startDevice(ada.at)).rejects.toMatchObject({ code: 'confirmation_required' });
    await f.service.confirm(ada.at, ada.device.get(await f.service.startConfirmation(ada.at)));
    await f.service.startDevice(ada.at);

    // A sender asks for a code and becomes a manager. That mailbox was not known to open the way to a manager when the code went out.
    const { memberId } = await f.members.add(f.a, { name: 'Sen', email: 'sen@example.com', role: 'sender' }, server), code = (await f.mailed('sen@example.com'))!;
    await f.members.changeRole(f.a, memberId, 'manager', server);
    await expect(f.service.enter('sen@example.com', code)).rejects.toMatchObject({ code: 'sign_in_refused' });
    await f.mailed('sen@example.com');
    await f.members.remove(f.a, memberId, server);
    expect((await f.admin.query("SELECT count(*)::int AS open FROM esign.sign_in_codes WHERE data->>'memberId'=$1 AND data->>'endedAt' IS NULL", [memberId])).rows[0].open).toBe(0);
  } finally { await f.close(); }
}, 30_000);
