import { routes, confirmation } from './office-routes.js';
import { readBytes } from './api.js';
import { button, content, control, element, screen, status } from './dom.js';
import { saveBytes, singleAction, verifyFile } from './logic.js';
import { carryBoxes, describeBoxes, describeEvent, describeReminders, describeSigner, endsBefore, fileName, localTime, officeMessage, orderOf, remindChoices, remindName, roleBoxes, signersFrom, signersLine, statusNames, statusOf, templatePeople, templateProblem, titleFrom, turnsOf } from './office-logic.js';
import { asksSomething, openBoxes } from './inputs.js';
import { templateScreens } from './office-templates.js';
import { batchScreens } from './office-batches.js';
import { showLook } from './look.js';

const bar = document.querySelector('#bar'), who = document.querySelector('#who'), menu = document.querySelector('#menu');
// The token is kept here only. It is never written to storage, so closing the page forgets it.
let token = null, me = null, lastCall = 0;
/** Only on the page where people sign in by themselves: shows that page again. */
let signInAgain = null;

async function call(name, { requestId = '', templateId = '', documentId = '', file = '', query = '', body, key, progress, signal } = {}) {
  // The page for signing in has addresses of its own and brings them along.
  const route = typeof name === 'string' ? routes[name] : name, pdf = body instanceof Blob;
  lastCall = Date.now();
  try {
    const response = await fetch(route.path.replace(':requestId', encodeURIComponent(requestId)).replace(':templateId', encodeURIComponent(templateId)).replace(':documentId', encodeURIComponent(documentId)).replace(':file', encodeURIComponent(file)) + query, {
      method: route.method, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(key ? { 'Idempotency-Key': key } : {}),
        ...(body === undefined ? {} : { 'Content-Type': pdf ? 'application/pdf' : 'application/json' }) },
      body: body === undefined ? undefined : pdf ? body : JSON.stringify(body), signal,
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw { code: problem.error?.code ?? 'unknown', message: problem.error?.message, issues: problem.error?.issues };
    }
    if (name === 'readOfficeFile' || name === 'readOfficeDocument' || name.bytes) return await readBytes(response, progress);
    if (name === 'officeLogo') return await response.blob();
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
  if (signInAgain) { turn++; leave?.(); leave = null; signInAgain('You were signed out. Sign in again to go on.'); return; }
  enter('This page is closed', 'It was open for too long or its link was already used. Open it again from your software.');
  tell({ type: 'osedocsign:session-ended' });
}
/** Only the addresses listed by the operator can show this page, and no message carries anything private. */
function tell(message) { if (window.parent !== window) window.parent.postMessage(message, '*'); }
// The page around this one cannot see that a browser refused to show it. It can only see that this did not come.
tell({ type: 'osedocsign:opened' });
/**
 * Runs one action at a time and shows what went wrong next to the button. `next` is what follows on the
 * screen. It is skipped when the person went to another screen in the meantime.
 */
function action(parent) {
  const mine = turn;
  const feedback = element('p', '', parent);
  feedback.className = 'transcript'; feedback.setAttribute('role', 'alert'); feedback.tabIndex = -1;
  const run = singleAction();
  return { feedback, run: (busy, work, next) => run(async () => {
    feedback.textContent = busy;
    let result;
    try { result = await work(); }
    catch (error) { if (mine === turn && error?.code !== 'ended') { feedback.textContent = officeMessage(error); feedback.focus(); } return; }
    if (mine !== turn) return;
    if (feedback.textContent === busy) feedback.textContent = '';
    await next?.(result);
  }) };
}
/** Asks in the page. Browsers do not show their own question from inside a frame. */
function askFirst(parent, label, question, yes, work, keep = 'Keep it') {
  const first = button(label, parent, () => { first.hidden = true; box.hidden = false; no.focus(); });
  const box = element('div', undefined, parent); box.className = 'actions'; box.hidden = true;
  element('span', question, box);
  button(yes, box, work);
  const no = button(keep, box, () => { box.hidden = true; first.hidden = false; first.focus(); });
}
/** The service takes a few uploads at a time. Waits for a place instead of asking the person to try again. */
async function whenFree(work, waiting) {
  const mine = turn;
  for (let tries = 1; ; tries++) {
    try { return await work(); }
    catch (error) {
      // The second means that the same thing was asked for twice, and the first is still being worked on.
      if (!['unavailable', 'idempotency_in_progress'].includes(error.code) || tries === 12 || mine !== turn) throw error;
      waiting();
      await new Promise(resolve => setTimeout(resolve, 5000));
      // Somebody who went to another screen has given up waiting.
      if (mine !== turn) throw error;
    }
  }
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
/** Puts a message below the field it belongs to, until somebody changes that field. */
function complaints() {
  let clear = () => {};
  return { clear: () => clear(), show(field, words) {
    clear();
    const note = element('p', words); note.id = 'problem'; note.className = 'transcript'; note.setAttribute('role', 'alert');
    // Inside a row of fields it would squeeze the others.
    (field.closest('.grid') ?? field.closest('label')).after(note);
    field.setAttribute('aria-invalid', 'true'); field.setAttribute('aria-describedby', note.id);
    const gone = () => clear();
    clear = () => { field.removeEventListener('input', gone); note.remove(); field.removeAttribute('aria-invalid'); field.removeAttribute('aria-describedby'); clear = () => {}; };
    field.addEventListener('input', gone);
    field.focus();
    note.scrollIntoView({ block: 'nearest' });
  } };
}
/** The third choice is only there when other software made a mix, and keeps it. */
function turnsControl(parent, now) {
  const turns = control(parent, 'When do they get the document?', 'select');
  for (const [value, name] of [['together', 'All at the same time'], ['ordered', 'One after another, in the order above'], ...(now === 'kept' ? [['kept', 'As it was set up: some at the same time, others after them']] : [])])
    element('option', name, turns).value = value;
  turns.value = now;
  // Moving somebody up means nothing unless the order counts.
  return { value: () => turns.value, moved() { if (turns.value === 'kept') turns.value = 'ordered'; } };
}

/** How often people are reminded, or null for never. */
function remindControl(parent, now) {
  const often = control(parent, 'Remind people who have not signed', 'select');
  for (const days of remindChoices(now)) element('option', remindName(days) + (days ? ', at most 5 times' : ''), often).value = String(days);
  often.value = String(now ?? 0);
  return { field: often, value: () => Number(often.value) || null };
}

// --- the list ---------------------------------------------------------------------

let filter = '';
async function documents() {
  const alive = enter('Documents', me.role === 'manager' ? 'Every document in ' + me.accountName + '.' : 'The documents you made.');
  const tools = element('div', undefined, content); tools.className = 'actions';
  const choose = control(tools, 'Show', 'select');
  for (const [value, name] of [['', 'All documents'], ...Object.entries(statusNames)]) element('option', name, choose).value = value;
  choose.value = filter;
  choose.addEventListener('change', () => { filter = choose.value; page(); });
  button('Refresh', tools, documents);
  const list = element('ul', undefined, content); list.className = 'documents';
  const more = element('div', undefined, content);
  let asked = 0;
  async function page(cursor) {
    const mine = ++asked;
    const query = '?limit=25' + (filter ? '&status=' + filter : '') + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const found = await load(alive, () => call('listOfficeRequests', { query }), documents);
    if (!found || !alive() || mine !== asked) return;
    more.replaceChildren();
    if (!cursor) list.replaceChildren();
    const before = list.children.length;
    if (!cursor && !found.data.length) element('p', filter ? 'No documents with this status.' : 'No documents yet. Choose New document to send your first one.', more);
    for (const request of found.data) {
      const item = element('li', undefined, list);
      const open = button(request.title, item, () => details(request.id));
      const who = element('p', signersLine(request.signers), item); who.id = 'who-' + request.id;
      // Several documents can have the same title.
      open.setAttribute('aria-describedby', who.id);
      const signed = request.signers.filter(signer => signer.status === 'signed').length;
      element('p', statusOf(request) + ' · ' + signed + ' of ' + request.signers.length + ' signed · ' + localTime(request.sentAt ?? request.createdAt) +
        (me.role === 'manager' ? ' · ' + (request.ownerName ?? 'made by other software') : ''), item);
    }
    if (found.nextCursor) button('Show more', more, event => { event.target.disabled = true; page(found.nextCursor); });
    if (cursor) list.children[before]?.querySelector('button').focus();
  }
  await page();
}

// --- one document ---------------------------------------------------------------------

async function details(requestId, message = '') {
  const alive = enter('Document', 'Loading…');
  const loaded = await load(alive, () => Promise.all([call('getOfficeRequest', { requestId }), call('listOfficeEvidence', { requestId })]), () => details(requestId));
  if (!loaded || !alive()) return;
  const [request, history] = loaded;
  if (request.status === 'draft') return check(requestId, message);
  screen(request.title, message || statusOf(request));
  const about = element('section', undefined, content);
  text(about, 'Status', statusOf(request) + (request.problem ? '. The signed files could not be made. Ask whoever runs this service.' : ''));
  text(about, 'Sender shown to the signers', request.senderName);
  if (me.role === 'manager') text(about, 'Made by', request.ownerName ?? 'other software');
  text(about, request.sentAt ? 'Sent' : 'Made', localTime(request.sentAt ?? request.createdAt));
  if (request.status === 'in_progress') {
    text(about, 'Can be signed until', localTime(request.expiresAt));
    text(about, 'Next reminder', describeReminders(request, history));
  }
  if (request.completedAt) text(about, 'Finished', localTime(request.completedAt));
  element('h2', 'People', about);
  const people = element('ol', undefined, about);
  for (const signer of request.signers) element('li', signer.name + ' (' + signer.email + '): ' + describeSigner(signer, request, history), people);
  if (repeatable === requestId) {
    // One key for the button, so that pressing it twice makes one.
    const key = crypto.randomUUID(), again = element('div', undefined, about); again.className = 'actions';
    button(request.status === 'voided' ? 'Make it again' : 'Make another one', again, () => openStart('', key));
  }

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
    }, () => details(requestId, 'New links are on their way. The earlier links no longer work.')));
    const everyDays = request.reminders ? null : 3;
    button(everyDays ? 'Remind every 3 days' : 'Stop reminders', buttons, () => doing.run('Saving…', () => call('changeOfficeReminders', { requestId, body: { everyDays } }),
      changed => details(requestId, everyDays ? changed.reminders.nextAt ? 'Reminders are on. Whoever has not signed gets one every 3 days, at most 5.' : 'Reminders are on, but none is planned now. “Next reminder” says why.' : 'Reminders are off. Nobody gets one any more.')));
    const reason = control(change, 'Reason for cancelling (the people you contacted are told that it was cancelled)');
    reason.maxLength = 500;
    button('Cancel this document', change, () => doing.run('Cancelling…', async () => {
      if (!reason.value.trim()) { reason.focus(); throw { code: 'reason', message: 'Write a short reason first.' }; }
      await call('voidOfficeRequest', { requestId, body: { reason: reason.value } });
    }, () => details(requestId, 'Cancelled. Nobody can sign it any more.')));
  }
  const past = element('details', undefined, content);
  element('summary', 'What happened so far', past);
  const events = element('ol', undefined, past);
  for (const event of history) element('li', describeEvent(event, request.signers), events);
  const end = element('div', undefined, content); end.className = 'actions';
  button('Refresh', end, () => details(requestId));
  if (request.batch) button('Open the table it came from', end, () => batches.follow(request.batch.id));
  button('Back to documents', end, documents);
}

// --- a new document ---------------------------------------------------------------------

const blank = () => ({ rows: [{ name: '', email: '' }], together: 'together', file: null, title: '', message: '', senderName: me.accountName, days: 14, remind: 3 });
const started = draft => Boolean(draft && (draft.file || draft.title.trim() || draft.message.trim() || draft.rows.some(row => row.name.trim() || row.email.trim()) || Object.values(draft.values ?? {}).some(value => value.trim())));
/** A form that was left without finishing it. It is kept until the page closes. */
let unfinished = null;

/** What a template fills in. The roles are in the order in which they sign. */
const fromTemplate = (t, before = blank()) => {
  const roles = orderOf(t.roles);
  return { ...before, template: { ...t, roles }, rows: roles.map(() => ({ name: '', email: '' })), atEnd: t.placement.mode !== 'fields', file: null, documentId: undefined,
    title: t.title, message: t.message ?? '', days: t.expiresInDays, remind: t.remindEveryDays, blanks: t.blanks ?? [], values: {} };
};
/** Puts the choice of a template above the form, once there is one to choose. */
async function offerTemplates(parent, form) {
  let found;
  try { found = (await call('listOfficeTemplates')).filter(each => !each.archived); }
  catch (error) {
    if (error.code === 'ended' || !parent.isConnected) return;
    const again = element('div', undefined, parent); again.className = 'actions';
    element('span', 'The templates could not be loaded.', again);
    button('Load the templates again', again, () => { again.remove(); offerTemplates(parent, form); });
    return;
  }
  if (!found.length || !parent.isConnected) return;
  const section = element('section', undefined, parent);
  const choose = control(section, 'From a template', 'select');
  element('option', 'Choose a template', choose).value = '';
  for (const each of found) element('option', each.name, choose).value = each.id;
  const doing = action(section);
  let asked = false;
  button('Use this template', section, () => doing.run('Loading the template…', async () => {
    if (!choose.value) { choose.focus(); throw { code: 'choice', message: 'Choose a template first.' }; }
    form.store();
    if (!asked && started(form.draft)) { asked = true; throw { code: 'choice', message: 'The template replaces what you filled in below. Choose Use this template again if that is what you want.' }; }
    return call('getOfficeTemplate', { templateId: choose.value });
  }, t => useTemplate(t, form.draft)));
  button('Send it to many people', section, () => doing.run('Loading the template…', async () => {
    if (!choose.value) { choose.focus(); throw { code: 'choice', message: 'Choose a template first.' }; }
    return call('getOfficeTemplate', { templateId: choose.value });
  }, t => batches.begin(t)));
}
function useTemplate(t, before) {
  // What was typed in the form before goes away with it.
  leave = null;
  unfinished = fromTemplate(t, before && { ...blank(), senderName: before.senderName });
  newDocument();
}

// --- the document that the software prepared ------------------------------------------------

/** The request that was made from it before, when this session can still make another one. */
let repeatable = null;
async function openStart(message = '', key) {
  const alive = enter('Your document', 'Getting it ready…');
  const answer = await load(alive, () => whenFree(() => call('openOfficeStart', { key }), () => { status.textContent = 'The service is busy with other documents. Yours is next…'; }), () => openStart(message, key));
  if (!answer || !alive()) return undefined;
  if (answer.form) {
    unfinished = startedForm(answer);
    return newDocument();
  }
  const { request, again } = answer;
  repeatable = again ? request.id : null;
  if (request.status === 'draft') return check(request.id, message || (again ? 'You started this document before. Nothing has been sent yet.' : ''));
  return details(request.id, message || 'You made this document before. This is where it stands now.');
}
/** The form with what the software knows. `wrong` is why it could not be made as it is. */
function startedForm({ form, issues }) {
  const { title, message, senderName, expiresInDays, remindEveryDays, template, people, values, documentId, filename, signers, placement } = form;
  const common = { title, message, senderName, days: expiresInDays, remind: remindEveryDays, fromStart: true, wrong: { code: 'invalid_request', issues } };
  // These fields have one line, and a browser would join the words.
  const row = ({ name, email, key, order }) => ({ name: name.replace(/\s+/g, ' ').trim(), email: email.trim(), key, order });
  if (template) return { ...fromTemplate(template), ...common, rows: people.map(row), values: Object.fromEntries(template.blanks?.map(({ key, kind }) => [key, kind === 'lines' ? values[key] ?? '' : (values[key] ?? '').replace(/\s+/g, ' ').trim()]) ?? []) };
  return { ...blank(), ...common, documentId, filename, placement, ...(signers.length ? { rows: orderOf(signers).map(row), together: turnsOf(signers) } : {}) };
}

/** With `replaces`, the form corrects a draft: the service puts the new one in its place. */
function newDocument(draft) {
  if (!draft && unfinished?.making) {
    const alive = enter('New document', 'One moment. The document you started is being checked.');
    unfinished.making.catch(() => {}).then(() => { if (alive()) newDocument(); });
    return;
  }
  // Leaving the screen before stores what was typed there, so this comes first.
  enter(draft ? 'Change the details' : 'New document', draft ? 'Nothing is sent until the last step.' : unfinished?.fromStart ? 'Complete what is missing. You see the finished document before anything is sent.' : 'Choose a PDF and say who has to sign it. Nothing is sent until the last step.');
  let note;
  const choice = !draft && !unfinished?.template && !unfinished?.fromStart && element('div', undefined, content);
  if (!draft) {
    if (unfinished?.template) {
      note = element('div', undefined, content); note.className = 'actions';
      element('span', 'This document is made from the template ' + unfinished.template.name + '.', note);
      button('Start without a template', note, () => { leave = null; unfinished = null; newDocument(); });
    } else if (started(unfinished)) {
      note = element('div', undefined, content); note.className = 'actions';
      element('span', unfinished.fromStart ? 'This document comes from your software.' : 'The document you started is still here.', note);
      button('Start with an empty form', note, () => { leave = null; unfinished = null; newDocument(); });
    } else unfinished = blank();
    draft = unfinished;
  }
  const form = element('form', undefined, content);
  form.noValidate = true;
  const about = element('section', undefined, form);
  element('h2', '1. The document', about);
  const { template } = draft, fixed = template ? template.roles.length : 0;
  // The PDF of a template or of the software is the one that is sent.
  const given = template ? template.filename : draft.fromStart ? draft.filename : '';
  const file = control(given ? element('div') : about, 'PDF file, up to 20 MB', 'input', 'file');
  file.accept = 'application/pdf,.pdf';
  if (given) text(about, 'PDF file', given);
  const chosen = element('p', draft.file ? 'Chosen: ' + draft.file.name : draft.replaces ? 'The PDF stays the same unless you choose another one.' : '', about);
  const title = control(about, 'Title'); title.maxLength = 200; title.value = draft.title;
  file.addEventListener('change', () => {
    if (!file.files[0]) return;
    draft.file = file.files[0]; draft.documentId = undefined; draft.uploadKey = crypto.randomUUID();
    chosen.textContent = 'Chosen: ' + draft.file.name;
    if (!title.value.trim()) title.value = titleFrom(draft.file.name);
  });

  // The texts for the blanks of a template. They are printed on the PDF before anybody sees it.
  const { blanks = [] } = draft, texts = new Map();
  let number = 2;
  const filling = blanks.length ? element('section', undefined, form) : null;
  if (filling) {
    element('h2', number++ + '. What to fill in', filling);
    for (const { key, label, kind, required, symbol } of blanks) {
      const field = control(filling, label + (symbol ? ', in ' + symbol : '') + (required ? '' : ' (you can leave this empty)'), kind === 'lines' ? 'textarea' : 'input', kind === 'date' ? 'date' : 'text');
      if (kind === 'lines') field.rows = 3;
      if (kind === 'money') field.inputMode = 'decimal';
      field.autocomplete = 'off'; field.value = draft.values[key] ?? '';
      texts.set(key, field);
    }
    // Only the PDF of the template has places for them.
    const other = () => { filling.hidden = Boolean(draft.file); };
    file.addEventListener('change', other); other();
  }
  const usesBlanks = () => blanks.length > 0 && !draft.file;

  const group = element('section', undefined, form);
  element('h2', number++ + '. The people who sign', group);
  const rows = element('div', undefined, group);
  const inputs = [];
  function keep() { draft.rows = inputs.map(row => ({ name: row.name.value, email: row.email.value, key: row.key, order: row.order })); }
  function show() {
    rows.replaceChildren(); inputs.length = 0;
    draft.rows.forEach((row, index) => {
      const box = element('fieldset', undefined, rows);
      element('legend', 'Person ' + (index + 1) + (index < fixed ? ': ' + template.roles[index].label : ''), box);
      const grid = element('div', undefined, box); grid.className = 'grid';
      const name = control(grid, 'Full name'); name.maxLength = 200; name.value = row.name; name.autocomplete = 'off';
      const email = control(grid, 'Email address', 'input', 'email'); email.maxLength = 254; email.value = row.email; email.autocomplete = 'off';
      inputs.push({ name, email, key: row.key, order: row.order });
      if (draft.rows.length > 1 && index >= fixed) {
        const change = element('div', undefined, box); change.className = 'actions';
        if (index > fixed) button('Move person ' + (index + 1) + ' up', change, () => { keep(); draft.rows.splice(index - 1, 0, ...draft.rows.splice(index, 1)); turns?.moved(); show(); inputs[index - 1].name.focus(); });
        button('Remove person ' + (index + 1), change, () => { keep(); draft.rows.splice(index, 1); show(); inputs[Math.max(0, index - 1)].name.focus(); });
      }
    });
    add.hidden = asks || draft.rows.length >= 20;
    places?.show();
  }
  // The boxes of a template are for its own roles. This comes before anything changes, never after.
  // What signers fill in needs those boxes, so then there is nothing to choose and nobody to add.
  const asks = Boolean(template && asksSomething(template.placement));
  const places = template?.placement.mode === 'fields' && !asks ? (() => {
    const choose = control(group, 'Where do they sign?', 'select');
    element('option', 'In the boxes of the template', choose).value = 'boxes';
    element('option', 'Everybody on a page added at the end', choose).value = 'page';
    const why = element('p', '', group);
    choose.addEventListener('change', () => { draft.atEnd = choose.value === 'page'; });
    return { show() {
      const more = draft.rows.length > fixed;
      choose.value = more || draft.atEnd ? 'page' : 'boxes'; choose.disabled = more;
      why.textContent = more ? 'The template has boxes only for its own roles. Because you added somebody, everybody signs on a page added at the end.'
        : 'The template has boxes only for its own roles. If you add another person, everybody signs on a page added at the end.';
    } };
  })() : null;
  const add = button('Add another person', group, () => { keep(); draft.rows.push({ name: '', email: '' }); show(); inputs.at(-1).name.focus(); });
  show();
  const turns = template ? null : turnsControl(group, draft.together);
  if (template) element('p', turnsOf(template.roles) === 'together' ? 'They all get the document at the same time.' : 'They get the document one after another, as the template says.' + (asks ? '' : ' Anybody you add comes last.'), group);

  const extra = element('section', undefined, form);
  element('h2', number + '. The email', extra);
  const sender = control(extra, 'Sender shown to the signers'); sender.maxLength = 200; sender.value = draft.senderName;
  const message = control(extra, 'Message (you can leave this empty)', 'textarea'); message.maxLength = 2000; message.rows = 4; message.value = draft.message;
  const days = control(extra, 'Days to sign (1 to 90)', 'input', 'number'); days.min = '1'; days.max = '90'; days.step = '1'; days.value = String(draft.days);

  function store() {
    keep();
    Object.assign(draft, { title: title.value, message: message.value, senderName: sender.value, together: turns?.value(), days: days.valueAsNumber });
    if (blanks.length) draft.values = Object.fromEntries([...texts].map(([key, field]) => [key, field.value]));
  }
  // Leaving stops an upload that is still running. What was typed is kept, and nothing is made from it.
  const stop = new AbortController();
  leave = () => { store(); stop.abort(); };
  if (choice) offerTemplates(choice, { draft, store });
  const problem = complaints();
  function fieldOf(error) {
    if (!Array.isArray(error?.issues)) return /^document_/.test(error?.code) && file.isConnected ? file : undefined;
    const fields = { title, message, senderName: sender, expiresInDays: days };
    for (const { path = '' } of error.issues) {
      if (path.startsWith('values.') && texts.has(path.slice(7))) return texts.get(path.slice(7));
      const person = /^signers\.(\d+)\.(name|email)$/.exec(path), field = person ? inputs[Number(person[1])]?.[person[2]] : fields[path];
      if (field) return field;
    }
    return undefined;
  }
  /** The service names roles and boxes, and the form has people. */
  const named = error => template ? templateProblem(error, template) : draft.placement ? templateProblem(error, { roles: draft.rows, placement: draft.placement }, 'make its box larger in the next step') : error;
  const next = element('section', undefined, form);
  const doing = action(next);
  const go = button(template ? 'Next: check and send' : 'Next: where they sign', next, () => form.requestSubmit(), true);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (go.getAttribute('aria-disabled') === 'true') return;
    store();
    problem.clear();
    doing.feedback.textContent = '';
    const first = missing();
    if (first) { problem.show(...first); return; }
    // What was checked is what gets sent, so nothing can be changed until the answer is here.
    const lock = on => { go.setAttribute('aria-disabled', String(on)); for (const part of [about, group, extra, ...[note, choice, filling].filter(Boolean)]) part.inert = on; };
    lock(true);
    let failed = null;
    const attempt = work => async () => { try { return await work(); } catch (error) { failed = named(error); throw failed; } };
    doing.run(template ? 'Making the draft…' : 'Checking the PDF. This can take a moment…', attempt(async () => {
      if (!template && !draft.documentId) {
        const { id } = await whenFree(() => call('uploadOfficeDocument', { query: '?filename=' + encodeURIComponent(draft.file.name.slice(0, 200)), body: new Blob([draft.file], { type: 'application/pdf' }), key: draft.uploadKey, signal: stop.signal }), () => { doing.feedback.textContent = 'Other documents are being uploaded. Yours is next…'; });
        // The form may be open again by now, with another file.
        if (stop.signal.aborted) throw { code: 'left' };
        draft.documentId = id;
      }
      const common = { title: draft.title, senderName: draft.senderName, expiresInDays: draft.days, remindEveryDays: draft.remind, ...(usesBlanks() ? { values: draft.values } : {}) };
      const body = template ? { template: { id: template.id, version: template.version }, ...common, message: draft.message, ...templatePeople(template.roles, draft.rows),
        signaturePage: template.placement.mode === 'fields' && (draft.atEnd || draft.rows.length > fixed) }
        : { documentId: draft.documentId, ...common, ...(draft.message.trim() ? { message: draft.message } : {}), signers: signersFrom(draft.rows, draft.together, draft.replaces?.signers.map(signer => signer.key)),
        ...(draft.replaces ? { replaces: draft.replaces.id } : {}) };
      if (draft.fromStart) body.fromStart = true;
      // The same details give the same draft, also when the first answer was lost.
      const shape = JSON.stringify(body);
      if (draft.shape !== shape) { draft.shape = shape; draft.key = crypto.randomUUID(); }
      draft.making = (async () => {
        try {
          const made = await whenFree(() => call(template ? 'createOfficeDraftFromTemplate' : 'createOfficeDraft', { body, key: draft.key }), () => { doing.feedback.textContent = 'The service is busy with other documents. Yours is next…'; });
          if (unfinished === draft) unfinished = null;
          return made;
        } finally { draft.making = undefined; }
      })();
      const old = draft.replaces;
      try {
        const { id, placement, signers } = await draft.making;
        if (template) return () => check(id);
        // The boxes of the software, for the people who are still there.
        if (draft.fromStart && draft.placement.mode === 'fields') return () => placeBoxes(id, roleBoxes(draft.placement, signers));
        // Another PDF needs new boxes. With the same one, only new people still need theirs.
        if (!old || draft.file) return () => boxes(id);
        // What signers fill in stays on the document, and somebody new still needs a signature box.
        if (placement.mode === 'fields' && !signers.every(signer => placement.fields.some(box => box.signerId === signer.id && box.type === 'signature'))) return () => placeBoxes(id);
        if (old.placement.mode !== 'fields' || placement.mode === 'fields') return () => check(id);
        return () => placeBoxes(id, carryBoxes(old.placement, old.signers, signers));
      } catch (error) {
        if (draft.fromStart && error.code === 'invalid_state') {
          if (unfinished === draft) unfinished = null;
          return () => openStart('This document was already made, so your last changes were not used.');
        }
        if (!old || error.code !== 'invalid_state') throw error;
        return () => details(old.id, 'This document was sent, deleted or already corrected in the meantime, so your changes were not used. A corrected draft is in your list of documents.');
      }
    }), go => go()).finally(() => {
      lock(false);
      const field = failed && fieldOf(failed);
      if (field && form.isConnected) { doing.feedback.textContent = ''; problem.show(field, officeMessage(failed)); }
    });
  });
  function missing() {
    if (!template && !draft.file && !draft.documentId) return [file, 'Choose a PDF file first.'];
    if (draft.file?.size > 20 * 1024 * 1024) return [file, 'This file is larger than 20 MB. Choose a smaller PDF.'];
    if (!draft.title.trim()) return [title, 'Give the document a title.'];
    if (usesBlanks()) for (const { key, label, kind, required } of blanks) {
      const field = texts.get(key);
      // A date that was only half typed in counts as empty for the browser.
      if (field.validity.badInput) return [field, label + ': Choose a complete date.'];
      if (required && !field.value.trim()) return [field, label + (kind === 'date' ? ': Choose a date.' : ' has to be filled in.')];
    }
    for (const [index, row] of inputs.entries()) {
      if (!row.name.value.trim()) return [row.name, 'Person ' + (index + 1) + ' needs a name.'];
      if (!row.email.value.trim() || !row.email.checkValidity()) return [row.email, 'Person ' + (index + 1) + ' needs a complete email address.'];
    }
    if (!draft.senderName.trim()) return [sender, 'Say who is sending the document.'];
    if (!Number.isInteger(draft.days) || draft.days < 1 || draft.days > 90) return [days, 'Choose between 1 and 90 days.'];
    return null;
  }
  if (draft.wrong) {
    const error = named(draft.wrong), first = missing() ?? [fieldOf(error), officeMessage(error)];
    draft.wrong = undefined;
    if (first[0]) problem.show(...first); else doing.feedback.textContent = first[1];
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
    if (asksSomething(view.placement)) throw { code: 'choice', message: 'The signers fill something in on this document, so they also sign in boxes. Choose Put boxes on the document, and delete those boxes first if you want a signature page instead.' };
    if (view.placement.mode !== 'signature_page') await call('saveOfficePlacement', { requestId, body: { revision: view.revision, placement: { mode: 'signature_page' } } });
  }, () => check(requestId)));
}
async function placeBoxes(requestId, start) {
  const alive = enter('Put boxes on the document', 'Loading the document…');
  const opened = await load(alive, async () => {
    const { placement } = await import('./place.js');
    return placement(placing(requestId), { key: 'office:' + requestId, active: alive, start, saved: () => { if (alive()) return check(requestId); } });
  }, () => placeBoxes(requestId, start));
  if (!opened) return;
  if (!alive()) { opened.dispose(); return; }
  leave = opened.dispose;
  const back = element('div', undefined, content); back.className = 'actions';
  button('Back without saving', back, () => check(requestId));
}

/** What was chosen on the last screen, for drafts that were not sent yet. */
const chosenReminders = new Map();
async function check(requestId, message = '') {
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
  status.textContent = message || 'This is exactly what the signers get. Nothing has been sent yet.';
  const about = element('section', undefined, content);
  text(about, 'Title', request.title);
  text(about, 'PDF file', boxed.filename);
  text(about, 'Sender shown to the signers', request.senderName);
  if (request.message) { const line = text(about, 'Message', request.message); line.className = 'transcript'; }
  const days = Math.round((Date.parse(request.expiresAt) - Date.parse(request.createdAt)) / 86_400_000);
  text(about, 'Days to sign', String(days));
  const signers = orderOf(request.signers), together = turnsOf(signers), ordered = together !== 'together';
  element('h2', signers.length === 1 ? 'Who signs' : ordered ? 'They sign one after another' : 'They sign in any order', about);
  const people = element('ol', undefined, about);
  for (const signer of signers) element('li', signer.name + ' – ' + signer.email, people);
  for (const warning of request.warnings) element('p', (warning.code === 'value_printed_as_codes' ? 'The text for ' + (request.blanks?.find(each => each.key === warning.blank)?.label ?? warning.blank)
    : 'The name of ' + request.signers.find(signer => signer.id === warning.signerId)?.name) + ' has letters that cannot be printed. It will appear as ' + warning.printed + '.', about);
  element('h2', 'Where they sign', about);
  const lines = describeBoxes(boxed.placement, request.signers);
  if (lines.length) { const list = element('ul', undefined, about); for (const line of lines) element('li', line, list); }
  else element('p', 'On a page that is added at the end of the document.', about);
  const change = element('div', undefined, about); change.className = 'actions';
  button('Change where they sign', change, () => boxes(requestId));
  if (request.mine) button('Change the details', change, () => newDocument({ replaces: { id: requestId, placement: boxed.placement, signers: request.signers }, documentId: request.documentId, file: null,
    title: request.title, message: request.message ?? '', senderName: request.senderName, days, remind: remind.value(), together, blanks: request.blanks, values: request.template?.values,
    rows: signers.map(({ name, email, key, order }) => ({ name, email, key, order })) }));
  // What was filled in belongs to this document only, and a template is kept for good.
  if (me.role === 'manager' && !request.template?.values) button('Save as template', change, () => templates.edit('draft:' + requestId, { fromDraft: true, name: '', documentId: request.documentId, filename: boxed.filename, pages: boxed.pages,
    title: request.title, message: request.message ?? '', expiresInDays: days, remindEveryDays: remind.value(), roles: signers.map(({ name, key, order }) => ({ label: '', was: name, key, order })),
    placement: carryBoxes(boxed.placement, signers, signers) }));

  let shown = false;
  const placed = openBoxes(boxed.placement).fields;
  view = ready.viewer(content, pdf, boxed.pages, () => placed, (_page, _unread, rendered) => { shown ||= rendered; update(); });
  const last = element('section', undefined, content);
  element('h2', 'Confirm and send', last);
  const remind = remindControl(last, chosenReminders.has(requestId) ? chosenReminders.get(requestId) : request.reminders?.everyDays);
  const noTime = element('p', '', last); noTime.id = 'no-time'; noTime.setAttribute('role', 'status');
  remind.field.setAttribute('aria-describedby', noTime.id);
  const fits = () => { noTime.textContent = endsBefore(remind.value(), request.expiresAt, Date.parse(request.createdAt)) ? 'The time to sign ends before the first reminder, so none goes out.' : ''; };
  remind.field.addEventListener('change', () => { chosenReminders.set(requestId, remind.value()); fits(); });
  fits();
  const label = element('label', undefined, last);
  const agree = element('input', undefined, label); agree.type = 'checkbox';
  element('span', confirmation.statement, label);
  element('p', 'Your name, ' + me.person.name + ', is recorded with this statement.', last);
  const doing = action(last);
  const sending = element('div', undefined, last); sending.className = 'actions';
  const go = button('Send to ' + (request.signers.length === 1 ? request.signers[0].name : request.signers.length + ' people'), sending, () => {
    if (go.getAttribute('aria-disabled') === 'true') {
      doing.feedback.textContent = pdf.incomplete || !shown ? 'The document has to be shown completely first.' : 'Tick the statement first.';
      return;
    }
    if (change.inert) return;
    // Nothing else can be done with the draft until it is known whether it was sent.
    const lock = on => { change.inert = on; removal.inert = on; };
    lock(true);
    doing.run('Sending…', async () => {
      // Always what the service says, never a guess: an answer can be lost, and a draft can be deleted elsewhere.
      try {
        await call('sendOfficeRequest', { requestId, body: { documentSha256: request.hashes.presented, placementRevision: boxed.revision, remindEveryDays: remind.value(), confirmation: { version: confirmation.version, accepted: true } } });
      } catch (error) {
        if (error.code === 'placement_changed') return () => check(requestId, officeMessage(error));
        if (error.code !== 'connection' && error.code !== 'invalid_state') throw error;
        const now = await call('getOfficeRequest', { requestId });
        if (now.status === 'draft') throw error;
        if (!now.sentAt) return () => details(requestId, 'This draft was deleted in the meantime. It was not sent.');
      }
      // Also when the person went to another screen in the meantime.
      tell({ type: 'osedocsign:sent', requestId });
      return () => details(requestId, 'Sent. Each person gets an email with their own private link' + (ordered ? ' when it is their turn.' : '.'));
    }, go => go()).finally(() => lock(false));
  }, true);
  const removal = element('div', undefined, last);
  askFirst(removal, 'Delete this draft', 'Delete it for good?', 'Yes, delete it', () => doing.run('Deleting…', async () => {
    try { await call('voidOfficeRequest', { requestId, body: { reason: 'Draft cancelled before sending', onlyDraft: true } }); }
    catch (error) {
      if (error.code !== 'invalid_state') throw error;
      return () => details(requestId, 'This document was sent or deleted in the meantime, so nothing was changed now. This is where it stands.');
    }
    return documents;
  }, go => go()));
  function update() { if (agree.checked) doing.feedback.textContent = ''; go.setAttribute('aria-disabled', String(!agree.checked || !shown || pdf.incomplete)); }
  agree.addEventListener('change', update);
  update();
  await view.show(1);
}

// --- templates, for managers ---------------------------------------------------------------

const templates = templateScreens({ call, enter, action, askFirst, load, text, whenFree, complaints, turnsControl, remindControl, leaving: work => { leave = work; }, busy: () => started(unfinished), use: useTemplate });

// --- one template to many people ---------------------------------------------------------

const batches = batchScreens({ call, enter, action, load, text, whenFree, complaints, remindControl, details, me: () => me, leaving: work => { leave = work; } });

// --- opening --------------------------------------------------------------------------

async function open() {
  const code = new URLSearchParams(location.hash.slice(1)).get('c');
  history.replaceState(null, '', location.pathname);
  if (!code) { ended(); return; }
  try {
    const session = await call('startOffice', { body: { code } });
    await show(session);
  } catch (error) {
    if (error.code === 'ended') return;
    enter('The page could not be opened', officeMessage(error));
    // The code may still be unused, but asking for a fresh link is always safe.
    tell({ type: 'osedocsign:session-ended' });
  }
}
/** The same screens for somebody who signed in here. `again` shows the page for signing in, and `signOut` ends the sign-in. */
export async function openScreens(session, again, signOut, peopleScreen) {
  signInAgain = again;
  // This page still knows what the person before typed and chose, and may be sending it. Loaded again, it knows nothing.
  if (me && me.person.id !== session.view.person.id) { location.reload(); return; }
  await show(session, signOut, peopleScreen);
}
async function show(session, signOut, peopleScreen) {
  token = session.token; me = session.view;
  who.classList.remove('with-logo'); menu.replaceChildren();
  who.textContent = me.accountName + ' · ' + me.person.name + (signOut ? ' (' + me.person.email + ')' : '') + (me.role === 'manager' ? ' (manager)' : '');
  showLook(me.look, who, () => call('officeLogo'));
  button('Documents', menu, documents);
  button('New document', menu, () => newDocument(), true);
  button('Send to many', menu, () => batches.list());
  if (me.role === 'manager') button('Templates', menu, () => templates.list());
  if (peopleScreen && me.role === 'manager') button('People', menu, peopleScreen({ call, enter, action, askFirst, load, me }));
  if (signOut) button('Sign out', menu, () => { leaveSession(); bar.hidden = true; turn++; leave?.(); leave = null; signOut(); });
  bar.hidden = false;
  await (me.start ? openStart() : documents());
}
// Typing a long form makes no calls by itself, so working on the page keeps the session open.
function working() { if (token && Date.now() - lastCall > 5 * 60_000) call('openOffice').catch(() => {}); }
for (const name of ['input', 'keydown', 'pointerdown', 'wheel']) document.addEventListener(name, working, { passive: true });
// Closing or leaving the page ends the session, so nobody can go back into it.
window.addEventListener('pagehide', leaveSession);
function leaveSession() {
  if (!token) return;
  fetch(routes.endOffice.path, { method: routes.endOffice.method, keepalive: true, credentials: 'omit', headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
  token = null;
}
window.addEventListener('pageshow', event => { if (!event.persisted) return; if (document.documentElement.dataset.signIn === undefined) ended(); else location.reload(); });
// A new link that only differs after the # does not load the page again by itself.
window.addEventListener('hashchange', () => { if (location.hash) location.reload(); });
// The page where people sign in by themselves opens the screens when it is ready.
if (document.documentElement.dataset.signIn === undefined) open();
