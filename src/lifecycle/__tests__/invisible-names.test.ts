import pg from 'pg';
import { expect, test } from 'vitest';
import { integration, until } from '../../__tests__/integration-fixture.js';
import { SENDER_CONFIRMATION } from '../../contract/index.js';
import { drawPng } from '../../pdf/png-fixtures.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { signFromLink } from '../../../examples/outside-client/client.mjs';

test.skipIf(!databaseUrl)('a request stored with names that nobody can see can still be read, sent and signed, but no new one is taken', async () => {
  const f = await integration(), database = new pg.Client({ connectionString: f.db.adminUrl });
  try {
    await database.connect();
    const { client } = await f.account(await f.start()), made = await f.request(client, 'first@example.com');
    await client.saveLogo(drawPng(60, 30, () => [20, 90, 60, 255])); await client.saveLook('#0b5d4e');
    const input = {
      documentId: made.documentId, title: 'Test document', senderName: 'Sender', send: false, signers: [{ key: 'one', name: 'Signer', email: 'old@example.com', order: 1 }],
      senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' },
    };
    await expect(client.createRequest({ ...input, senderName: '\u3164' } as never)).rejects.toThrow(/invalid_input|422|400/);
    const draft = await client.createRequest(input as never);
    await database.query(`UPDATE esign.requests SET data=jsonb_set(jsonb_set(jsonb_set(data,'{request,senderName}','"\u3164"'),'{request,title}','"\u2800"'),'{request,signers,0,name}','"\u3164"') WHERE id=$1`, [draft.id]);
    expect(await client.getRequest(draft.id)).toMatchObject({ senderName: '\u3164', title: '\u2800', signers: [{ name: '\u3164' }] });
    await client.sendRequest(draft.id);
    const link = await until(() => f.mailbox('old@example.com')), mail = f.mail.find(each => each.to.email === 'old@example.com')!;
    // A logo would stand there without a name. The colour stays.
    expect(mail.text).toMatch(/^Sent through a signing service\. It has not checked the name of the sender\.\n\nHello,\n/);
    expect([mail.logo, mail.html.includes('<img'), mail.html.includes('#0b5d4e')]).toEqual([undefined, false, true]);
    const view = await (await fetch(`${f.config.baseUrl}/link/sign/${draft.id}`, { headers: { authorization: 'Bearer ' + new URL(link).hash.slice(3) } })).json() as { look: object };
    expect(view.look).toEqual({ colours: expect.any(Object) });
    await signFromLink(link, { method: 'typed', typedName: 'Ada Lovelace', nameDifferenceAccepted: true });
    await until(async () => (await client.getRequest(draft.id)).status === 'completed' || undefined);
  } finally { await database.end(); await f.close(); }
}, 60_000);
