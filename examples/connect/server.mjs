// A very small piece of software with OS-EDOCSIGN in its sidebar. It needs Node 22 and no packages.
//
//   SIGNING_URL=http://localhost:3000 SIGNING_API_KEY=esk_... node examples/connect/server.mjs
//
// Then open http://localhost:4000. The signing service must list this address in OFFICE_FRAME_ORIGINS.
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/**
 * One call to the signing service. `customer` is the company this person works in, with your own permanent id for it.
 * Leave it out when your key belongs to one single account.
 */
async function signing({ signingUrl, apiKey, customer }, method, path, body, headers = {}) {
  const pdf = body instanceof Uint8Array;
  const ask = async (method, path, body, headers) => {
    const response = await fetch(new URL(path, signingUrl), {
      method, headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': pdf && method === 'POST' ? 'application/pdf' : 'application/json', ...headers },
      body: body instanceof Uint8Array ? body : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
    return { ok: response.ok, status: response.status, body: await response.json() };
  };
  const again = () => ask(method, path, body, { ...headers, ...(customer && { 'X-Signing-Account': customer.id }) });
  let answer = await again();
  if (customer && answer.body.error?.code === 'account_unknown') {
    // The first call for this customer: make their account, then ask again.
    const made = await ask('PUT', '/v1/accounts/' + encodeURIComponent(customer.id), { name: customer.name });
    if (!made.ok) throw new Error('The signing service answered ' + made.status + ' when making an account');
    answer = await again();
  }
  // Somebody pressed twice, and the service is still working on the first call.
  for (let tries = 0; tries < 10 && answer.body.error?.code === 'idempotency_in_progress'; tries++) { await new Promise(resolve => setTimeout(resolve, 500)); answer = await again(); }
  // The paths say what is wrong. The texts around them can hold names, so they stay out of your logs.
  if (!answer.ok) throw Object.assign(new Error(['The signing service answered', answer.status, answer.body.error?.code, ...(answer.body.error?.issues ?? []).map(issue => issue.path)].join(' ')), { code: answer.body.error?.code });
  return answer.body;
}

/**
 * Asks the signing service for a one-time link. Run this on your server only: the API key must never reach a browser.
 * With `start`, the screens open with that document ready to check and send. With `confirmEveryMinutes`, they end by
 * themselves unless `confirmOffice` is called within that time.
 */
export const officeLink = ({ person, role = 'sender', metadata = {}, start, confirmEveryMinutes = 15, ...service }) =>
  signing(service, 'POST', '/v1/office-sessions', { person, role, metadata, start, confirmEveryMinutes }); // { url, expiresAt }

/** Says that this person may still use the screens, in the role they have now. */
const confirmOffice = ({ person, role = 'sender', ...service }) => signing(service, 'POST', '/v1/office-sessions/confirm', { personId: person.id, role });

/** The same PDF is stored once, however often it is sent. */
const upload = (user, filename, pdf) => signing(user, 'POST', '/v1/documents?filename=' + encodeURIComponent(filename), pdf, { 'Idempotency-Key': createHash('sha256').update(pdf).digest('hex') });

/** Stands for your own database. What is missing here is asked for on the screen. */
export const exampleRecord = () => ({ id: 'flat-4', address: '4 Main Street, Example Town', firstDay: '2027-02-01', rent: '950.00',
  tenant: { name: 'Terry Tenant', email: 'terry@example.com' }, reportId: null });

/** "Send for signing" on a record, with a template that is filled in from the record. */
async function leaseLink(user, record) {
  const link = () => officeLink({ ...user, metadata: { record: record.id, document: 'lease' }, start: {
    template: { reference: 'lease' },
    people: [{ role: 'tenant', name: record.tenant.name, email: record.tenant.email }],
    values: { address: record.address, first_day: record.firstDay, rent: record.rent },
  } });
  try { return await link(); }
  catch (error) { if (error.code !== 'not_found') throw error; }
  // This customer has no such template yet. Managers can also make or change it in the screens.
  const pdf = simplePdf(['Lease agreement', '', 'Address', '', 'First day', '', 'Rent each month']);
  const { id: documentId } = await upload(user, 'lease.pdf', pdf);
  const blank = (key, label, kind, y, more) => ({ key, label, kind, boxes: [{ page: 1, x: 200, y, width: 300, height: 20 }], ...more });
  try {
    await signing(user, 'POST', '/v1/templates', { reference: 'lease', name: 'Lease', documentId, title: 'Lease agreement', message: 'Please read and sign your lease.',
      roles: [{ key: 'tenant', label: 'Tenant', order: 1 }], placement: signatureOf('tenant'),
      blanks: [blank('address', 'Address', 'text', 106), blank('first_day', 'First day', 'date', 154), blank('rent', 'Rent each month', 'money', 202, { symbol: '£' })] }, { 'Idempotency-Key': randomUUID() });
  } catch (error) { if (error.code !== 'template_reference_used') throw error; } // somebody else was faster
  return link();
}

/** "Send for signing" on a record, with a PDF that your software makes itself. */
async function reportLink(user, record) {
  if (!record.reportId) {
    const pdf = simplePdf(['Handover report', '', record.address, '', 'The flat was handed over with two keys.']);
    // Keep the id with your record. A PDF that is made again is another document, and pressing the button again would then make a second draft.
    const { id } = await upload(user, 'handover-report.pdf', pdf);
    record.reportId = id;
  }
  const { name, email } = record.tenant;
  return officeLink({ ...user, metadata: { record: record.id, document: 'report' }, start: {
    documentId: record.reportId, title: 'Handover report',
    // Without a complete name and address, leave the people out: the screen asks for them.
    ...(name && email ? { signers: [{ key: 'tenant', name, email, order: 1 }], placement: signatureOf('tenant') } : {}),
  } });
}
const signatureOf = signer => ({ mode: 'fields', fields: [{ signer, type: 'signature', page: 1, x: 60, y: 600, width: 220, height: 50 }] });

/** One page with a few lines of plain text. Your software has its own way to make PDFs. */
function simplePdf(lines) {
  const text = lines.map(line => `(${line.replace(/[^ -~]/g, '?').replace(/[\\()]/g, '\\$&')}) Tj T*`).join(' ');
  const drawing = `BT /F1 12 Tf 24 TL 60 772 Td ${text} ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let file = '%PDF-1.7\n';
  const starts = objects.map((object, index) => { const at = file.length; file += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + starts.map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(file, 'latin1');
}

/** `signedInUser` stands for your own login. It returns the person using your software and their company, or null. */
export function exampleSoftware({ signingUrl, apiKey, signedInUser, record = exampleRecord() }) {
  // What each button opens.
  const links = { '/signing-link': officeLink, '/records/flat-4/lease': user => leaseLink(user, record), '/records/flat-4/report': user => reportLink(user, record) };
  const files = { '/': ['index.html', 'text/html'], '/page.css': ['page.css', 'text/css'], '/page.js': ['page.js', 'text/javascript'], '/osedocsign-frame.js': ['osedocsign-frame.js', 'text/javascript'] };
  return createServer(async (req, res) => {
    const answer = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        // Your page must allow the frame, and should not let others frame it.
        // Without blob: Firefox and Safari silently refuse to save files from the frame.
        'Content-Security-Policy': `default-src 'self'; img-src 'self' data:; frame-src ${new URL(signingUrl).origin} blob:; frame-ancestors 'none'` });
      res.end(body);
    };
    try {
      const file = files[req.url];
      if (req.method === 'GET' && file) return answer(200, await readFile(new URL(file[0], import.meta.url)), file[1]);
      if (req.method === 'POST' && (req.url === '/signing-open' || Object.hasOwn(links, req.url))) {
        // Another website must not be able to make your user's browser ask for links.
        if (!['same-origin', undefined].includes(req.headers['sec-fetch-site'])) return answer(403, '{}');
        // Always take the person from your own login, never from what the browser sends.
        const user = await signedInUser(req);
        if (!user) return answer(401, '{}');
        // The open page asks this every few minutes. Somebody who lost access got the 401 above, and the screens end.
        if (req.url === '/signing-open') return answer(200, JSON.stringify(await confirmOffice({ signingUrl, apiKey, ...user })));
        // Your software also checks here that this person may use this record.
        return answer(200, JSON.stringify(await links[req.url]({ signingUrl, apiKey, ...user })));
      }
      return answer(404, '{}');
    } catch (error) {
      console.error(error.message);
      return answer(502, '{}');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { SIGNING_URL = 'http://localhost:3000', SIGNING_API_KEY, PORT = '4000' } = process.env;
  if (!SIGNING_API_KEY) { console.error('Set SIGNING_API_KEY to a key with the scopes accounts:manage,sessions:create,documents:write,templates:write.'); process.exit(1); }
  const signedInUser = () => ({ customer: { id: 'customer-1', name: 'Example Ltd' }, person: { id: 'user-1', name: 'Example User', email: 'user@example.com' } });
  exampleSoftware({ signingUrl: SIGNING_URL, apiKey: SIGNING_API_KEY, signedInUser })
    .listen(Number(PORT), '127.0.0.1', () => console.log(`Open http://localhost:${PORT}`));
}
