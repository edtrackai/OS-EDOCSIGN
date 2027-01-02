import { expect, test } from 'vitest';
import { SENDER_CONFIRMATION, type SignatureRequest } from '../../contract/index.js';
import { madeLanguages } from '../../languages/__tests__/made.js';
import { integration, until } from '../../__tests__/integration-fixture.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { signFromLink } from '../../../examples/outside-client/client.mjs';
import { officeFixture, refused, words } from './fixture.js';

const spoken = (r: SignatureRequest) => Object.fromEntries(r.signers.map(({ key, language }) => [key, language ?? null]));

test.skipIf(!databaseUrl)('the software says a language for each person of a template, and the office screens use the one of the customer', async () => {
  const t = await officeFixture({}, madeLanguages('pl', 'ro')), { client } = t.account;
  try {
    const document = await client.uploadPdf(t.f.bytes, 'lease.pdf'), box = (signer: string, x: number) => ({ signer, type: 'signature' as const, page: 1, x, y: 40, width: 120, height: 40 });
    const template = await client.createTemplate({ name: 'Lease', documentId: document.id, title: 'Lease', roles: [{ key: 'landlord', label: 'Landlord', order: 1 }, { key: 'tenant', label: 'Tenant', order: 2 }], placement: { mode: 'fields', fields: [box('landlord', 20), box('tenant', 200)] } });
    await client.saveAccountLanguage('pl');
    const person = (role: string, language?: string) => ({ role, name: 'Ada Signer', email: role + '@example.com', ...(language ? { language } : {}) });
    const guest = (language: string) => ({ key: 'guest', name: 'Cat Guest', email: 'cat@example.com', order: 3, language });
    const use = (people: ReturnType<typeof person>[], language: string) => client.createRequestFromTemplate({ template: { id: template.id }, people, extraPeople: [guest(language)], signaturePage: true, senderName: 'Example Ltd', send: false, senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Software user' } });
    expect(spoken(await use([person('tenant', 'ro'), person('landlord')], 'en-GB'))).toEqual({ landlord: 'pl', tenant: 'ro', guest: null });
    // The refusal names the place where the software wrote it, and not the one in the request that would have been made.
    await expect(use([person('tenant', 'uk'), person('landlord')], 'pl')).rejects.toMatchObject({ code: 'invalid_request', issues: [{ path: 'people.0.language' }] });
    await expect(use([person('tenant'), person('landlord')], 'uk')).rejects.toMatchObject({ code: 'invalid_request', issues: [{ path: 'extraPeople.0.language' }] });

    const ann = await t.open(), signer = (key: string, name = 'Signer') => ({ key, name, email: key + '@example.com', order: 1 });
    const draft = await ann.draft('Agreement', [signer('one'), signer('two')]);
    expect(spoken(draft)).toEqual({ one: 'pl', two: 'pl' });
    // A correction keeps what was settled. Only somebody new gets the default of today.
    await client.saveAccountLanguage('ro');
    const corrected = await ann.ok('createOfficeDraft', {}, { documentId: draft.documentId, title: 'Agreement', senderName: 'Example Ltd', signers: [signer('one', 'Corrected'), signer('three')], replaces: draft.id });
    expect(spoken(corrected)).toEqual({ one: 'pl', three: 'ro' });
    // The screens cannot show a language yet, so nobody can hand them one that would get lost.
    await refused(ann.call('createOfficeDraft', {}, { documentId: draft.documentId, title: 'Agreement', senderName: 'Example Ltd', signers: [{ ...signer('one'), language: 'pl' }] }), 400, 'invalid_request');
  } finally { await t.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('the drafts can be tried on this computer up to the finished certificate', async () => {
  const f = await integration({ SIGNING_LANGUAGES: 'pl,ro' });
  try {
    const service = await f.start(), { client } = await f.account(service);
    expect(await client.getAccountLanguage()).toEqual({ language: 'en-GB', available: ['en-GB', 'pl', 'ro'] });
    for (const [language, name, statement] of [['pl', 'Polish', 'Potwierdzam, że nazywam się Zoë Łąka, że przeczytałem lub przeczytałam ten dokument'], ['ro', 'Romanian', 'Confirm că sunt Zoë Łąka, că am citit acest document și sunt de acord cu el']] as const) {
      const document = await client.uploadPdf(f.bytes, 'lease.pdf'), email = language + '@example.com';
      const { id } = await client.createRequest({ documentId: document.id, title: 'Lease', senderName: 'Example Ltd', signers: [{ key: 'one', name: 'Zoë Łąka', email, order: 1, language }], senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Software user' } });
      const view = await signFromLink(await until(() => f.mailbox(email)));
      expect([view.language, view.consent.text.startsWith(statement)]).toEqual([language, true]);
      await until(async () => (await client.getRequest(id)).status === 'completed' || undefined);
      const certificate = (await words(await client.download(id, 'certificate'))).replace(/\s+/g, ' ');
      expect(certificate).toContain(view.consent.text);
      expect(certificate).toContain(`Language of the page at signing ${name} This was a trial: nobody had confirmed the translation that this signer was shown.`);
      // Every email says it first, also where nobody reads the language.
      const mails = await until(() => { const own = f.mail.filter(({ to }) => to.email === email); return own.length >= 2 ? own : undefined; });
      for (const { text, html } of mails) {
        expect(text).toMatch(/^This is a trial: nobody has confirmed the translation below\. Not for real signatures\.\n\n\S/);
        expect(html).toMatch(new RegExp(`^<p lang="en-GB">This is a trial: [^<]+</p><div lang="${language}">`));
      }
    }
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('the whole service uses no draft on a real address, and says so in the log', async () => {
  const f = await integration({ BASE_URL: 'https://sign.example.com', TRUST_PROXY: 'false', SIGNING_LANGUAGES: 'pl,ro' });
  try {
    const service = await f.start(), { apiKey } = await f.account(service);
    const read = async (path: string) => (await fetch(`http://127.0.0.1:${f.config.port}${path}`, { headers: { authorization: 'Bearer ' + apiKey } })).text();
    expect(JSON.parse(await read('/v1/account/language'))).toEqual({ language: 'en-GB', available: ['en-GB'] });
    // So the page for signing shows no list of languages.
    expect(await read('/assets/languages.js')).toBe('export const languages = [];');
    expect(f.logs.map(line => JSON.parse(line) as { level: string; message: string; kind?: string }).filter(({ message }) => message === 'signing_language_not_confirmed').map(({ level, kind }) => [level, kind])).toEqual([['warn', 'pl'], ['warn', 'ro']]);
  } finally { await f.close(); }
}, 30_000);
