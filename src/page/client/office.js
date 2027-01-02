import { routes, confirmation } from './office-routes.js';
import { readBytes } from './api.js';
import { button, content, control, element, screen, status } from './dom.js';
import { saveBytes, singleAction, verifyFile } from './logic.js';
import { describeBoxes, describeEvent, describeSigner, fileName, localTime, officeMessage, signersFrom, statusNames, titleFrom } from './office-logic.js';

const bar = document.querySelector('#bar'), who = document.querySelector('#who'), menu = document.querySelector('#menu');
// The token is kept here only. It is never written to storage, so closing the page forgets it.
let token = null, me = null;

async function call(name, { requestId = '', file = '', query = '', body, key, progress } = {}) {
  const route = routes[name], pdf = body instanceof Blob;
  try {
    const response = await fetch(route.path.replace(':requestId', encodeURIComponent(requestId)).replace(':file', encodeURIComponent(file)) + query, {
      method: route.method, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(key ? { 'Idempotency-Key': key } : {}),
        ...(body === undefined ? {} : { 'Content-Type': pdf ? 'application/pdf' : 'application/json' }) },
      body: body === undefined ? undefined : pdf ? body : JSON.stringify(body),
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw { code: problem.error?.code ?? 'unknown', message: problem.error?.message, issues: problem.error?.issues };
    }
    if (name === 'readOfficeFile') return await readBytes(response, progress);
    return response.status === 204 ? null : await response.json();
  } catch (error) {
    if (error?.code === 'office_session_ended') { ended(); throw { code: 'ended' }; }
    if (typeof error?.code === 'string') throw error;
    throw { code: 'connection' };
  }
}

// --- moving between screens ------------------------------------------------------

let turn = 0, leave = null;
/** Starts a screen and clears up the one before. The result says whether the person is still on it. */
function enter(title, message) {
  const mine = ++turn;
  leave?.(); leave = null;
  screen(title, message);
  return () => mine === turn;
}
function ended() {
  token = null;
  bar.hidden = true;
  enter('This page is closed', 'It was open for too long or its link was already used. Open it again from your software.');
  // Only the addresses listed by the operator can show this page, and the message carries nothing private.
  if (window.parent !== window) window.parent.postMessage({ type: 'osedocsign:session-ended' }, '*');
}
/** Runs one action at a time and shows what went wrong next to the button. */
function action(parent) {
  const feedback = element('p', '', parent);
  feedback.className = 'transcript'; feedback.setAttribute('role', 'alert'); feedback.tabIndex = -1;
  const run = singleAction();
  return { feedback, run: (busy, work) => run(async () => {
    feedback.textContent = busy;
    try { await work(); if (feedback.textContent === busy) feedback.textContent = ''; }
    catch (error) { if (error.code !== 'ended') { feedback.textContent = officeMessage(error); feedback.focus(); } }
  }) };
}
async function load(alive, work, again) {
  try { return await work(); }
  catch (error) {
    if (error.code === 'ended' || !alive()) return undefined;
    status.textContent = officeMessage(error);
    button('Try again', content, again);
    return undefined;
  }
}
function text(parent, label, value) {
  const line = element('p', undefined, parent);
  element('strong', label + ': ', line);
  line.append(value);
  return line;
}

// --- the list ---------------------------------------------------------------------

let filter = '';
async function documents() {
  const alive = enter('Documents', me.role === 'manager' ? 'Every document in ' + me.accountName + '.' : 'The documents you made.');
  const tools = element('div', undefined, content); tools.className = 'actions';
  const choose = control(tools, 'Show', 'select');
  for (const [value, name] of [['', 'All documents'], ...Object.entries(statusNames)]) element('option', name, choose).value = value;
  choose.value = filter;
  choose.addEventListener('change', () => { filter = choose.value; documents(); });
  button('Refresh', tools, documents);
  const list = element('ul', undefined, content); list.className = 'documents';
  const more = element('div', undefined, content);
  async function page(cursor) {
    const query = '?limit=25' + (filter ? '&status=' + filter : '') + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const found = await load(alive, () => call('listOfficeRequests', { query }), documents);
    if (!found || !alive()) return;
    more.replaceChildren();
    if (!cursor && !found.data.length) element('p', filter ? 'No documents with this status.' : 'No documents yet. Choose New document to send your first one.', more);
    for (const request of found.data) {
      const item = element('li', undefined, list);
      button(request.title, item, () => details(request.id));
      const signed = request.signers.filter(signer => signer.status === 'signed').length;
      element('p', statusNames[request.status] + ' · ' + signed + ' of ' + request.signers.length + ' signed · ' + localTime(request.sentAt ?? request.createdAt) +
        (me.role === 'manager' ? ' · ' + (request.ownerName ?? 'made by other software') : ''), item);
    }
    if (found.nextCursor) button('Show more', more, event => { event.target.disabled = true; page(found.nextCursor); });
  }
  await page();
}

// --- one document ---------------------------------------------------------------------

async function details(requestId, message = '') {
  const alive = enter('Document', 'Loading…');
  const request = await load(alive, () => call('getOfficeRequest', { requestId }), () => details(requestId));
  if (!request || !alive()) return;
  if (request.status === 'draft') return check(requestId);
  screen(request.title, message || statusNames[request.status]);
  const about = element('section', undefined, content);
  text(about, 'Status', statusNames[request.status] + (request.problem ? '. The signed files could not be made. Ask whoever runs this service.' : ''));
  text(about, 'Sender shown to the signers', request.senderName);
  if (me.role === 'manager') text(about, 'Made by', request.ownerName ?? 'other software');
  text(about, 'Sent', localTime(request.sentAt ?? request.createdAt));
  if (request.status === 'in_progress') text(about, 'Can be signed until', localTime(request.expiresAt));
  if (request.completedAt) text(about, 'Finished', localTime(request.completedAt));
  element('h2', 'People', about);
  const people = element('ol', undefined, about);
  for (const signer of request.signers) element('li', signer.name + ' (' + signer.email + '): ' + describeSigner(signer, request.status), people);

  const files = element('section', undefined, content);
  element('h2', 'Files', files);
  const saving = element('div', undefined, files); saving.className = 'actions';
  const download = action(files);
  const offer = request.status === 'completed' ? { sealed: 'Signed document', certificate: 'Certificate', proof: 'Proof file', original: 'Original' } : { original: 'Original' };
  for (const [file, name] of Object.entries(offer)) button('Download: ' + name, saving, () => download.run('Downloading…', async () => {
    const bytes = await call('readOfficeFile', { requestId, file, progress: progress => { download.feedback.textContent = progress; } });
    await verifyFile(bytes, bytes.byteLength, request.hashes[file]);
    saveBytes(bytes, fileName(request.title, file), file === 'proof' ? 'application/json' : 'application/pdf');
    download.feedback.textContent = 'The file is complete and is being saved.' + (window.parent === window ? '' : ' If it does not appear in your downloads, tell the people who look after this software.');
  }), file === 'sealed');

  if (request.status === 'in_progress') {
    const change = element('section', undefined, content);
    element('h2', 'Remind or cancel', change);
    const buttons = element('div', undefined, change); buttons.className = 'actions';
    const doing = action(change);
    button('Send the links again', buttons, () => doing.run('Sending…', async () => {
      try { await call('resendOfficeRequest', { requestId }); }
      catch (error) { throw error.code === 'email_limit' ? { code: 'email_limit', message: 'Wait at least a minute between emails. If you see this again tomorrow morning too, the daily limit has been reached.' } : error; }
      await details(requestId, 'New links are on their way. The earlier links no longer work.');
    }));
    const reason = control(change, 'Reason for cancelling (the people you contacted are told that it was cancelled)');
    reason.maxLength = 500;
    button('Cancel this document', change, () => doing.run('Cancelling…', async () => {
      if (!reason.value.trim()) { reason.focus(); throw { code: 'reason', message: 'Write a short reason first.' }; }
      await call('voidOfficeRequest', { requestId, body: { reason: reason.value } });
      await details(requestId, 'Cancelled. Nobody can sign it any more.');
    }));
  }
  const past = element('details', undefined, content);
  element('summary', 'What happened so far', past);
  past.addEventListener('toggle', async () => {
    if (!past.open || past.dataset.loaded) return;
    past.dataset.loaded = '1';
    const events = element('ol', undefined, past);
    try { for (const event of await call('listOfficeEvidence', { requestId })) element('li', describeEvent(event, request.signers), events); }
    catch (error) { if (error.code !== 'ended') { events.remove(); delete past.dataset.loaded; past.open = false; status.textContent = officeMessage(error); } }
  });
  const end = element('div', undefined, content); end.className = 'actions';
  button('Refresh', end, () => details(requestId));
  button('Back to documents', end, documents);
}

// --- a new document ---------------------------------------------------------------------

function newDocument(draft = { rows: [{ name: '', email: '' }], together: true, file: null, title: '', message: '', senderName: me.accountName, days: 14 }) {
  enter('New document', 'Choose a PDF and say who has to sign it. Nothing is sent until the last step.');
  const form = element('form', undefined, content);
  form.noValidate = true;
  const about = element('section', undefined, form);
  element('h2', '1. The document', about);
  const file = control(about, 'PDF file, up to 20 MB', 'input', 'file');
  file.accept = 'application/pdf,.pdf';
  const chosen = element('p', draft.file ? 'Chosen: ' + draft.file.name : '', about);
  const title = control(about, 'Title'); title.maxLength = 200; title.value = draft.title;
  file.addEventListener('change', () => {
    if (!file.files[0]) return;
    draft.file = file.files[0]; draft.documentId = undefined; draft.uploadKey = crypto.randomUUID();
    chosen.textContent = 'Chosen: ' + draft.file.name;
    if (!title.value.trim()) title.value = titleFrom(draft.file.name);
  });

  const group = element('section', undefined, form);
  element('h2', '2. The people who sign', group);
  const rows = element('div', undefined, group);
  const inputs = [];
  function keep() { draft.rows = inputs.map(row => ({ name: row.name.value, email: row.email.value })); }
  function show() {
    rows.replaceChildren(); inputs.length = 0;
    draft.rows.forEach((row, index) => {
      const box = element('fieldset', undefined, rows);
      element('legend', 'Person ' + (index + 1), box);
      const grid = element('div', undefined, box); grid.className = 'grid';
      const name = control(grid, 'Full name'); name.maxLength = 200; name.value = row.name; name.autocomplete = 'off';
      const email = control(grid, 'Email address', 'input', 'email'); email.maxLength = 254; email.value = row.email; email.autocomplete = 'off';
      inputs.push({ name, email });
      if (draft.rows.length > 1) {
        const change = element('div', undefined, box); change.className = 'actions';
        if (index) button('Move person ' + (index + 1) + ' up', change, () => { keep(); draft.rows.splice(index - 1, 0, ...draft.rows.splice(index, 1)); show(); inputs[index - 1].name.focus(); });
        button('Remove person ' + (index + 1), change, () => { keep(); draft.rows.splice(index, 1); show(); inputs[Math.max(0, index - 1)].name.focus(); });
      }
    });
    add.hidden = draft.rows.length >= 20;
  }
  const add = button('Add another person', group, () => { keep(); draft.rows.push({ name: '', email: '' }); show(); inputs.at(-1).name.focus(); });
  show();
  const turns = control(group, 'When do they get the document?', 'select');
  element('option', 'All at the same time', turns).value = 'together';
  element('option', 'One after another, in the order above', turns).value = 'ordered';
  turns.value = draft.together ? 'together' : 'ordered';

  const extra = element('section', undefined, form);
  element('h2', '3. The email', extra);
  const sender = control(extra, 'Sender shown to the signers'); sender.maxLength = 200; sender.value = draft.senderName;
  const message = control(extra, 'Message (you can leave this empty)', 'textarea'); message.maxLength = 2000; message.rows = 4; message.value = draft.message;
  const days = control(extra, 'Days to sign (1 to 90)', 'input', 'number'); days.min = '1'; days.max = '90'; days.step = '1'; days.value = String(draft.days);

  const next = element('section', undefined, form);
  const doing = action(next);
  const go = button('Next: where they sign', next, () => form.requestSubmit(), true);
  form.addEventListener('submit', event => {
    event.preventDefault();
    keep();
    Object.assign(draft, { title: title.value, message: message.value, senderName: sender.value, together: turns.value === 'together', days: days.valueAsNumber });
    const problem = missing();
    if (problem) { doing.feedback.textContent = problem[1]; problem[0].focus(); return; }
    go.setAttribute('aria-disabled', 'true');
    doing.run('Checking the PDF. This can take a moment…', async () => {
      if (!draft.documentId)
        draft.documentId = (await call('uploadOfficeDocument', { query: '?filename=' + encodeURIComponent(draft.file.name.slice(0, 200)), body: new Blob([draft.file], { type: 'application/pdf' }), key: draft.uploadKey })).id;
      const body = { documentId: draft.documentId, title: draft.title, senderName: draft.senderName, expiresInDays: draft.days,
        ...(draft.message.trim() ? { message: draft.message } : {}), signers: signersFrom(draft.rows, draft.together) };
      // The same details give the same draft, also when the first answer was lost.
      const shape = JSON.stringify(body);
      if (draft.shape !== shape) { draft.shape = shape; draft.key = crypto.randomUUID(); }
      const request = await call('createOfficeDraft', { body, key: draft.key });
      await boxes(request.id);
    }).finally(() => go.setAttribute('aria-disabled', 'false'));
  });
  function missing() {
    if (!draft.file) return [file, 'Choose a PDF file first.'];
    if (draft.file.size > 20 * 1024 * 1024) return [file, 'This file is larger than 20 MB. Choose a smaller PDF.'];
    if (!draft.title.trim()) return [title, 'Give the document a title.'];
    for (const [index, row] of inputs.entries()) {
      if (!row.name.value.trim()) return [row.name, 'Person ' + (index + 1) + ' needs a name.'];
      if (!row.email.value.trim() || !row.email.checkValidity()) return [row.email, 'Person ' + (index + 1) + ' needs a complete email address.'];
    }
    if (!draft.senderName.trim()) return [sender, 'Say who is sending the document.'];
    if (!Number.isInteger(draft.days) || draft.days < 1 || draft.days > 90) return [days, 'Choose between 1 and 90 days.'];
    return null;
  }
}

/** The placing page speaks in its own route names. */
const placing = requestId => async (name, body) => {
  if (name === 'openPlacement') return call('openOfficePlacement', { requestId });
  if (name === 'readPlacementDocument') return call('readOfficeFile', { requestId, file: 'presented', progress: message => { status.textContent = message; } });
  if (name === 'keepPlacement') return call('openOffice');
  return call('saveOfficePlacement', { requestId, body });
};
function boxes(requestId) {
  enter('Where do they sign?', 'Put boxes on the document, or let the service add a page for the signatures at the end.');
  const section = element('section', undefined, content);
  const choices = element('div', undefined, section); choices.className = 'actions';
  const doing = action(section);
  button('Put boxes on the document', choices, () => placeBoxes(requestId), true);
  button('Add a signature page at the end', choices, () => doing.run('Saving…', async () => {
    const view = await call('openOfficePlacement', { requestId });
    if (view.placement.mode !== 'signature_page') await call('saveOfficePlacement', { requestId, body: { revision: view.revision, placement: { mode: 'signature_page' } } });
    await check(requestId);
  }));
}
async function placeBoxes(requestId) {
  const alive = enter('Put boxes on the document', 'Loading the document…');
  const opened = await load(alive, async () => {
    const { placement } = await import('./place.js');
    return placement(placing(requestId), { key: 'office:' + requestId, active: alive, saved: () => check(requestId) });
  }, () => placeBoxes(requestId));
  if (!opened) return;
  if (!alive()) { opened.dispose(); return; }
  leave = opened.dispose;
  const back = element('div', undefined, content); back.className = 'actions';
  button('Back without saving', back, () => check(requestId));
}

async function check(requestId) {
  const alive = enter('Check and send', 'Loading the document…');
  let pdf, view;
  const ready = await load(alive, async () => {
    const [request, boxed, bytes, tools] = await Promise.all([call('getOfficeRequest', { requestId }), call('openOfficePlacement', { requestId }),
      call('readOfficeFile', { requestId, file: 'presented' }), import('./document.js')]);
    pdf = await tools.verifiedDocument(bytes, request.hashes.presented);
    return { request, boxed, viewer: tools.viewer };
  }, () => details(requestId));
  if (!ready) return;
  if (!alive()) { pdf.destroy(); return; }
  const { request, boxed } = ready;
  leave = () => { view?.dispose(); pdf.destroy(); };
  status.textContent = 'This is exactly what the signers get. Nothing has been sent yet.';
  const about = element('section', undefined, content);
  text(about, 'Title', request.title);
  text(about, 'Sender shown to the signers', request.senderName);
  if (request.message) { const line = text(about, 'Message', request.message); line.className = 'transcript'; }
  text(about, 'Days to sign', String(Math.round((Date.parse(request.expiresAt) - Date.parse(request.createdAt)) / 86_400_000)));
  const ordered = new Set(request.signers.map(signer => signer.order)).size > 1;
  element('h2', ordered ? 'They sign one after another' : 'They sign in any order', about);
  const people = element('ol', undefined, about);
  for (const signer of request.signers) element('li', signer.name + ' – ' + signer.email, people);
  for (const warning of request.warnings) element('p', 'The name of ' + request.signers.find(signer => signer.id === warning.signerId)?.name + ' has letters that cannot be printed. It will appear as ' + warning.printed + '.', about);
  element('h2', 'Where they sign', about);
  const lines = describeBoxes(boxed.placement, request.signers);
  if (lines.length) { const list = element('ul', undefined, about); for (const line of lines) element('li', line, list); }
  else element('p', 'On a page that is added at the end of the document.', about);
  const change = element('div', undefined, about); change.className = 'actions';
  button('Change where they sign', change, () => boxes(requestId));

  let shown = false;
  view = ready.viewer(content, pdf, boxed.pages, () => boxed.placement.mode === 'fields' ? boxed.placement.fields : [], (_page, _unread, rendered) => { shown ||= rendered; update(); });
  const last = element('section', undefined, content);
  element('h2', 'Confirm and send', last);
  const label = element('label', undefined, last);
  const agree = element('input', undefined, label); agree.type = 'checkbox';
  label.append(confirmation.statement);
  element('p', 'Your name, ' + me.person.name + ', is recorded with this statement.', last);
  const doing = action(last);
  const sending = element('div', undefined, last); sending.className = 'actions';
  const go = button('Send to ' + (request.signers.length === 1 ? request.signers[0].name : request.signers.length + ' people'), sending, () => {
    if (go.getAttribute('aria-disabled') === 'true') {
      doing.feedback.textContent = pdf.incomplete || !shown ? 'The document has to be shown completely first.' : 'Tick the statement first.';
      return;
    }
    doing.run('Sending…', async () => {
      try {
        await call('sendOfficeRequest', { requestId, body: { documentSha256: request.hashes.presented, placementRevision: boxed.revision, confirmation: { version: confirmation.version, accepted: true } } });
      } catch (error) {
        // The answer may have been lost after the service sent it. Ask instead of guessing.
        if (error.code !== 'connection' && error.code !== 'invalid_state') throw error;
        if ((await call('getOfficeRequest', { requestId })).status === 'draft') throw error;
      }
      await details(requestId, 'Sent. Each person gets an email with their own private link' + (ordered ? ' when it is their turn.' : '.'));
    });
  }, true);
  button('Delete this draft', sending, () => doing.run('Deleting…', async () => {
    await call('voidOfficeRequest', { requestId, body: { reason: 'Draft cancelled before sending' } });
    await documents();
  }));
  function update() { if (agree.checked) doing.feedback.textContent = ''; go.setAttribute('aria-disabled', String(!agree.checked || !shown || pdf.incomplete)); }
  agree.addEventListener('change', update);
  update();
  await view.show(1);
}

// --- opening --------------------------------------------------------------------------

async function open() {
  const code = new URLSearchParams(location.hash.slice(1)).get('c');
  history.replaceState(null, '', location.pathname);
  if (!code) { ended(); return; }
  try {
    const session = await call('startOffice', { body: { code } });
    token = session.token; me = session.view;
  } catch (error) {
    if (error.code === 'ended') return;
    enter('The page could not be opened', officeMessage(error));
    // The code may still be unused, but asking for a fresh link is always safe.
    if (window.parent !== window) window.parent.postMessage({ type: 'osedocsign:session-ended' }, '*');
    return;
  }
  who.textContent = me.accountName + ' · ' + me.person.name + (me.role === 'manager' ? ' (manager)' : '');
  button('Documents', menu, documents);
  button('New document', menu, () => newDocument(), true);
  bar.hidden = false;
  await documents();
}
// Closing or leaving the page ends the session, so nobody can go back into it.
window.addEventListener('pagehide', () => {
  if (!token) return;
  fetch(routes.endOffice.path, { method: routes.endOffice.method, keepalive: true, credentials: 'omit', headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
  token = null;
});
window.addEventListener('pageshow', event => { if (event.persisted) ended(); });
// A new link that only differs after the # does not load the page again by itself.
window.addEventListener('hashchange', () => { if (location.hash) location.reload(); });
open();
