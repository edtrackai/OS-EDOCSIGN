import { routes, confirmationMany } from './office-routes.js';
import { button, content, control, element, screen, status } from './dom.js';
import { saveBytes } from './logic.js';
import { localTime, officeMessage } from './office-logic.js';
import { openBoxes } from './inputs.js';
import { languages } from './languages.js';
import { decodeTable, readTable, TableProblem } from './table.js';
import { batchText, countStates, daysText, documentsText, emailsText, emptyTable, failedTable, fieldsOf, findColumns, listTable, missingChoice, printed, problemsOf, readCell, rowsFor, sendAgain, shortText, stateName, stateOf, wayOf, ways, whyNot } from './batch-logic.js';

const shortMost = 200;
/** One saved template to many people: a table, its columns, a look at the documents, and the list of what happened to each. */
export function batchScreens({ call, enter, action, load, text, whenFree, complaints, remindControl, details, me, leaving }) {
  const ask = (name, batchId, { row = '', ...options } = {}, bytes = false) => call({ ...routes[name], path: routes[name].path.replace(':batchId', encodeURIComponent(batchId)).replace(':row', String(row)), bytes }, options);
  /** What was started and not sent. It is kept until the page closes, and nowhere else. */
  let work = null;
  const actions = parent => { const box = element('div', undefined, parent); box.className = 'actions'; return box; };
  const saveTable = (words, name) => saveBytes(new TextEncoder().encode(words), name.replace(/[^\p{L}\p{N} -]+/gu, ' ').trim().slice(0, 60) + '.csv', 'text/csv');

  // --- all of them --------------------------------------------------------------------

  async function list() {
    const alive = enter('Send to many', 'One saved template to many people. Each of them gets their own document.');
    const tools = actions(content);
    if (work) button('Go on with the table you started', tools, () => form(), true);
    button('Refresh', tools, () => list());
    const start = element('section', undefined, content), items = element('ul', undefined, content), more = element('div', undefined, content);
    items.className = 'documents';
    const found = await load(alive, () => Promise.all([call('listOfficeTemplates'), call('listOfficeBatches')]), () => list());
    if (!found || !alive()) return;
    const templates = found[0].filter(each => !each.archived);
    if (templates.length) {
      const choose = control(start, 'Template', 'select'), doing = action(start);
      element('option', 'Choose a template', choose).value = '';
      for (const each of templates) element('option', each.name, choose).value = each.id;
      button('Use this template', start, () => doing.run('Loading the template…', async () => {
        if (!choose.value) { choose.focus(); throw { code: 'choice', message: 'Choose a template first.' }; }
        return call('getOfficeTemplate', { templateId: choose.value });
      }, begin), !work);
    } else element('p', me().role === 'manager' ? 'You need a template first. Make one under Templates.' : 'There is no template yet. Ask a manager to make one.', start);
    function show({ data, nextCursor }, first) {
      more.replaceChildren();
      if (first && !data.length) element('p', 'Nothing was sent to many people yet.', more);
      const before = items.children.length;
      for (const batch of data) {
        const item = element('li', undefined, items), { counts } = batch;
        button(batch.templateName, item, () => follow(batch.id));
        element('p', { running: 'Going out now', stopped: 'Stopped', finished: 'Finished' }[batch.status] + ' · ' + counts.sent + ' of ' + documentsText(batch.rows) + ' sent' + (counts.failed ? ' · ' + counts.failed + ' did not go out' : '') + ' · ' + localTime(batch.confirmedAt ?? batch.createdAt) +
          (me().role === 'manager' ? ' · ' + (batch.ownerName ?? 'made by other software') : ''), item);
      }
      if (nextCursor) button('Show more', more, async event => {
        event.target.disabled = true;
        const next = await load(alive, () => call('listOfficeBatches', { query: '?cursor=' + encodeURIComponent(nextCursor) }), () => list());
        if (next && alive()) show(next);
      });
      if (!first) items.children[before]?.querySelector('button').focus();
    }
    show(found[1], true);
  }

  // --- the table and its columns --------------------------------------------------------

  function begin(template) {
    work = { template, fields: fieldsOf(template, languages), table: null, pasted: '', choices: {}, leftOut: new Set(), title: template.title, message: template.message ?? '', senderName: me().accountName, days: template.expiresInDays, remind: template.remindEveryDays };
    form();
  }
  function form() {
    const { template, fields } = work, mine = work;
    enter('Send to many: ' + template.name, 'Give a table with one row for each document. Nothing is sent until the last step.');
    const again = actions(content);
    button('Choose another template', again, () => { leaving(null); work = null; list(); });
    const given = element('section', undefined, content);
    element('h2', '1. The table', given);
    element('p', 'The first row has the names of the columns. Save it from your spreadsheet as CSV (the best is “CSV UTF-8”), or copy the rows and paste them here. At most 500 rows. Only the columns that you choose below leave this computer.', given);
    button('Save an empty table with the right columns', actions(given), () => saveTable(emptyTable(fields), template.name));
    const file = control(given, 'Table file (CSV)', 'input', 'file'); file.accept = '.csv,.tsv,.txt,text/csv,text/plain';
    const paste = control(given, 'Or paste the rows here, with the names of the columns', 'textarea'); paste.rows = 4; paste.value = mine.pasted; paste.spellcheck = false;
    button('Use the pasted rows', actions(given), () => take(() => paste.value, 'Pasted rows', paste));
    const shown = element('div', undefined, given);

    const rest = element('form', undefined, content); rest.noValidate = true;
    const columns = element('section', undefined, rest);
    const about = element('section', undefined, rest);
    element('h2', '3. The same for everybody', about);
    const title = control(about, 'Title'); title.maxLength = 200; title.value = mine.title;
    const message = control(about, 'Message (you can leave this empty)', 'textarea'); message.maxLength = 2000; message.rows = 4; message.value = mine.message;
    const sender = control(about, 'Sender shown to the signers'); sender.maxLength = 200; sender.value = mine.senderName;
    const days = control(about, 'Days to sign (1 to 90)', 'input', 'number'); days.min = '1'; days.max = '90'; days.step = '1'; days.value = String(mine.days);
    const remind = remindControl(about, mine.remind);
    const next = element('section', undefined, rest), doing = action(next), wrong = element('div', undefined, next), go = button('Check all rows', next, () => rest.requestSubmit(), true);
    const problem = complaints();
    const store = () => Object.assign(mine, { pasted: paste.value.length > 2_000_000 ? '' : paste.value, title: title.value, message: message.value, senderName: sender.value, days: days.valueAsNumber, remind: remind.value() });
    leaving(store);

    async function take(read, name, field) {
      problem.clear();
      try { mine.table = { ...readTable(await read()), name }; }
      catch (error) {
        if (!(error instanceof TableProblem)) throw error;
        problem.show(field, (error.row ? 'Row ' + error.row + ': ' : '') + error.message);
        return;
      }
      if (work !== mine || !rest.isConnected) return;
      const found = findColumns(fields, mine.table.columns);
      // What was chosen before stays when the corrected table has the same column.
      mine.choices = Object.fromEntries(fields.map(({ id }) => { const old = mine.choices[id]; return [id, old && (old.column === undefined ? old.same !== undefined || old.empty : mine.table.columns[old.column] === old.name) ? old : named(found[id])]; }));
      mine.leftOut = new Set(); wrong.replaceChildren(); doing.feedback.textContent = '';
      showTable();
      shown.querySelector('h3').focus();
    }
    const named = choice => choice.column === undefined ? choice : { ...choice, name: mine.table.columns[choice.column] };
    file.addEventListener('change', () => { if (file.files[0]) { const chosen = file.files[0]; take(async () => decodeTable(new Uint8Array(chosen.size > 5 * 1024 * 1024 ? 5 * 1024 * 1024 + 1 : await chosen.arrayBuffer())), chosen.name, file); } });

    function showTable() {
      const { table } = mine;
      rest.hidden = !table;
      shown.replaceChildren(); columns.replaceChildren();
      if (!table) return;
      const head = element('h3', table.name + ': ' + documentsText(table.rows.length), shown); head.tabIndex = -1;
      element('p', table.rows.length > 5 ? 'These are the first five rows. Are all letters right? If not, save the table as CSV UTF-8 and choose it again.' : 'Are all letters right? If not, save the table as CSV UTF-8 and choose it again.', shown);
      const first = element('ul', undefined, shown); first.className = 'documents';
      for (const { row, cells } of table.rows.slice(0, 5)) {
        const item = element('li', undefined, first);
        element('strong', 'Row ' + row, item);
        const filled = cells.flatMap((cell, index) => cell.trim() ? [table.columns[index] + ': ' + cell.slice(0, 200)] : []);
        element('p', filled.slice(0, 12).join(' · ') + (filled.length > 12 ? ' · and ' + (filled.length - 12) + ' more' : ''), item).className = 'transcript';
      }
      element('h2', '2. Which column is which', columns);
      for (const field of fields) showField(field);
    }
    const selects = new Map();
    function showField(field) {
      const { table } = mine, box = element('fieldset', undefined, columns);
      element('legend', field.label + (field.required ? '' : ' (can stay empty)'), box);
      const choose = control(box, 'Comes from', 'select');
      element('option', 'Choose a column', choose).value = '';
      table.columns.forEach((name, index) => { element('option', 'Column: ' + name.slice(0, 80), choose).value = String(index); });
      element('option', 'The same for everybody', choose).value = 'same';
      if (!field.required) element('option', 'Leave it empty', choose).value = 'empty';
      const same = control(box, 'For everybody', field.kind === 'lines' ? 'textarea' : 'input', field.kind === 'date' ? 'date' : field.kind === 'email' ? 'email' : 'text'), sameLabel = same.parentElement;
      same.autocomplete = 'off';
      const way = control(box, field.kind === 'date' ? 'How are the dates written?' : 'How are the amounts written?', 'select'), wayLabel = way.parentElement;
      element('option', 'Choose', way).value = '';
      for (const [value, name] of Object.entries(ways[field.kind] ?? {})) element('option', name, way).value = value;
      const example = element('p', '', box); example.className = 'hint'; example.setAttribute('role', 'status');
      const choice = () => mine.choices[field.id];
      const update = () => {
        const now = choice(), proof = wayOf(field, now, table.rows), fixed = now.same !== undefined;
        choose.value = now.column !== undefined ? String(now.column) : now.same !== undefined ? 'same' : now.empty ? 'empty' : '';
        sameLabel.hidden = now.same === undefined; if (now.same !== undefined && same.value !== now.same) same.value = now.same;
        wayLabel.hidden = proof !== 'either'; way.value = now.way ?? '';
        const first = fixed ? { cells: [now.same] } : now.column === undefined ? undefined : table.rows.find(({ cells }) => cells[now.column].trim());
        example.textContent = '';
        if (field.kind === 'language' && now.empty) { example.textContent = 'Everybody starts with the usual language of your account, and can choose another one on the page.'; return; }
        if (fixed ? !['money', 'language'].includes(field.kind) || !now.same.trim() : now.column === undefined) return;
        if (!first) { example.textContent = 'This column is empty.'; return; }
        if (proof === 'mixed') { example.textContent = missingChoice([field], mine.choices, table.rows).message; return; }
        if (proof === 'either' && !now.way) return;
        const cell = first.cells[fixed ? 0 : now.column], read = readCell(field, cell, proof === 'either' ? now.way : proof === 'same' ? Object.keys(ways[field.kind])[0] : proof);
        example.textContent = (fixed ? '' : 'Row ' + first.row + ': ') + (read.problem ? '“' + cell.trim().slice(0, 60) + '”. ' + read.problem + '.' : field.kind === 'date' || field.kind === 'money' ? '“' + cell.trim() + '” is printed as ' + printed(field, read.value) + '.' : field.kind === 'language' ? languages.find(({ code }) => code === read.value).name : read.value.slice(0, 200));
      };
      choose.addEventListener('change', () => { mine.choices[field.id] = choose.value === 'same' ? { same: same.value } : choose.value === 'empty' ? { empty: true } : choose.value === '' ? {} : named({ column: Number(choose.value) }); problem.clear(); update(); });
      same.addEventListener('input', () => { mine.choices[field.id] = { ...choice(), same: same.value }; update(); });
      way.addEventListener('change', () => { mine.choices[field.id] = { ...choice(), way: way.value || undefined }; update(); });
      selects.set(field.id, { choose, same, way });
      update();
    }
    function missing() {
      const open = missingChoice(fields, mine.choices, mine.table.rows);
      if (open) { const at = selects.get(open.field.id); return [open.same ? at.same : open.way ? at.way : at.choose, open.message]; }
      if (!mine.title.trim()) return [title, 'Give the documents a title.'];
      if (!mine.senderName.trim()) return [sender, 'Say who is sending the documents.'];
      if (!Number.isInteger(mine.days) || mine.days < 1 || mine.days > 90) return [days, 'Choose between 1 and 90 days.'];
      return null;
    }
    /** What is wrong, with the numbers of the spreadsheet. Whoever does not want to correct it can leave those rows out. */
    function showWrong(problems, count, bad) {
      wrong.replaceChildren();
      const good = mine.table.rows.length - mine.leftOut.size - bad.size;
      const head = element('h3', bad.size ? (good ? documentsText(good) + (good === 1 ? ' is' : ' are') + ' right, ' : '') + bad.size + (bad.size === 1 ? ' is' : ' are') + ' not' : 'This table cannot be sent', wrong); head.tabIndex = -1;
      const items = element('ul', undefined, wrong);
      for (const { row, text } of problems.slice(0, shortMost)) element('li', (row ? 'Row ' + row + ', ' : '') + text, items);
      if (count > Math.min(problems.length, shortMost)) element('p', 'And ' + (count - Math.min(problems.length, shortMost)) + ' more.', wrong);
      element('p', bad.size ? 'Correct the table in your spreadsheet and give it again.' : 'Nothing was sent.', wrong);
      if (bad.size && good) button('Leave ' + (bad.size === 1 ? 'this row' : 'these ' + bad.size + ' rows') + ' out and check again', actions(wrong), () => { for (const row of bad) mine.leftOut.add(row); rest.requestSubmit(); });
      head.focus({ preventScroll: true }); head.scrollIntoView({ block: 'start' });
    }
    rest.addEventListener('submit', event => {
      event.preventDefault();
      if (go.getAttribute('aria-disabled') === 'true') return;
      store(); problem.clear(); wrong.replaceChildren();
      const first = missing();
      if (first) { problem.show(...first); return; }
      const lock = on => { go.setAttribute('aria-disabled', String(on)); for (const part of [again, given, columns, about]) part.inert = on; };
      lock(true);
      const made = rowsFor(fields, mine.choices, mine.table.rows, mine.leftOut);
      doing.run('Checking ' + documentsText(made.rows.length) + '…', async () => {
        try {
          return await whenFree(() => call('checkOfficeBatch', { body: { template: { id: template.id, version: template.version }, title: mine.title, message: mine.message, senderName: mine.senderName, expiresInDays: mine.days, remindEveryDays: mine.remind, rows: made.rows } }),
            () => { doing.feedback.textContent = 'The service is busy with other documents. Yours is next…'; });
        } catch (error) {
          // Too many days, or an address that is in one row too often: that is about the table as well.
          if (error.issues?.some(({ path }) => /^rows/.test(path ?? ''))) return { batch: null, wrong: error.issues.flatMap(({ path }) => { const [, index] = /^rows\.(\d+)/.exec(path) ?? []; return index === undefined ? [] : [Number(index)]; }), issues: error.issues, issueCount: error.issues.length };
          if (error.code === 'rate_limited') throw { code: 'rate_limited', message: 'You checked many tables in the last hour. Wait a little and try again.' };
          throw error;
        }
      }, found => {
        if (work !== mine) return undefined;
        if (found.batch) return check(mine, found, made);
        const problems = problemsOf(found.issues ?? [], made.numbers, fields, made.problems), bad = new Set([...made.problems.map(({ row }) => row), ...(found.wrong ?? []).map(index => made.numbers[index])]);
        showWrong(problems, Math.max(problems.length, found.issueCount ?? 0), bad);
        return undefined;
      }).finally(() => lock(false));
    });
    showTable();
  }

  // --- the last look ------------------------------------------------------------------------

  async function check(mine, { batch, days, repeated, sentBefore }, { numbers, rows }) {
    const alive = enter('Check and send', 'Loading the first document…'), { template } = mine;
    const about = element('section', undefined, content);
    text(about, 'Template', batch.templateName);
    text(about, 'Title', mine.title);
    text(about, 'Sender shown to the signers', mine.senderName);
    if (mine.message) text(about, 'Message', mine.message).className = 'transcript';
    const today = new Date(), midnight = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1));
    text(about, 'When', daysText(days, midnight.toLocaleTimeString(undefined, { timeStyle: 'short' }) + ' your time'));
    const people = new Set(rows.flatMap(row => row.people.map(({ email }) => email.toLowerCase()))).size;
    text(about, 'Emails', emailsText(days, people, new Set(template.roles.map(({ order }) => order)).size > 1));
    if (mine.leftOut.size) text(about, 'Left out', (mine.leftOut.size === 1 ? 'row ' : 'rows ') + [...mine.leftOut].sort((a, b) => a - b).join(', '));
    if (repeated.length) text(about, 'In more than one row', repeated.slice(0, 5).map(({ email, rows }) => email + ' (' + rows + ')').join(', ') + (repeated.length > 5 ? ' and ' + (repeated.length - 5) + ' more' : ''));
    button('Change something', actions(about), () => form());

    const look = element('section', undefined, content);
    element('h2', 'Look at the documents', look);
    const number = control(look, 'Document number, from 1 to ' + batch.rows, 'input', 'number'); number.min = '1'; number.max = String(batch.rows); number.step = '1'; number.value = '1';
    button('Show this document', actions(look), () => { const row = number.valueAsNumber; if (Number.isInteger(row) && row >= 1 && row <= batch.rows) open(row); else finding.feedback.textContent = 'Write a number from 1 to ' + batch.rows + '.'; });
    const which = element('p', '', look), finding = action(look), page = element('div', undefined, look);
    const last = element('section', undefined, content);
    element('h2', 'Confirm and send', last);
    const before = sentBefore.length ? element('label', undefined, last) : null, again = before && element('input', undefined, before);
    if (again) {
      again.type = 'checkbox';
      const same = sentBefore.length === 1 ? 'Row ' + numbers[sentBefore[0].row - 1] + ' was' : sentBefore.length + ' of these rows were';
      element('span', same + ' sent with the same texts before, the last time on ' + localTime(sentBefore.map(({ at }) => at).sort().at(-1)) + '. Tick here to send ' + (sentBefore.length === 1 ? 'it' : 'them') + ' once more.', before);
    }
    const label = element('label', undefined, last), agree = element('input', undefined, label); agree.type = 'checkbox';
    element('span', confirmationMany.statement, label);
    element('p', 'This is about all ' + documentsText(batch.rows) + '. Your name, ' + me().person.name + ', is recorded with this statement.', last);
    const doing = action(last);
    let shown = false, pdf, view, asked = 0, tools;
    const ready = () => agree.checked && (!again || again.checked) && shown;
    const update = () => { if (ready()) doing.feedback.textContent = ''; go.setAttribute('aria-disabled', String(!ready())); };
    const go = button('Send ' + documentsText(batch.rows), actions(last), () => {
      if (!ready()) { doing.feedback.textContent = !shown ? 'The first document has to be shown completely first.' : again && !again.checked ? 'Tick that you want to send the same documents once more, or go back and change the table.' : 'Tick the statement first.'; return; }
      if (about.inert) return;
      about.inert = look.inert = true;
      doing.run('Sending…', async () => {
        try { await ask('sendOfficeBatch', batch.id, { body: { contentSha256: batch.contentSha256, confirmation: { version: confirmationMany.version, accepted: true } } }); }
        catch (error) {
          if (error.code === 'not_found') throw { code: 'gone', message: 'This table was checked more than a day ago. Go back and check it again.' };
          // The answer can be lost after it was sent. The service knows.
          if (error.code !== 'connection' || (await ask('getOfficeBatch', batch.id)).batch.status === 'checked') throw error;
        }
        if (work === mine) work = null;
      }, () => follow(batch.id)).finally(() => { about.inert = look.inert = false; });
    }, true);
    agree.addEventListener('change', update); again?.addEventListener('change', update); update();
    const placed = openBoxes(template.placement).fields;
    leaving(() => { asked++; view?.dispose(); pdf?.destroy(); });
    async function open(row) {
      const turn = ++asked;
      await finding.run('Making document ' + row + ' of ' + batch.rows + '…', async () => {
        tools ??= await import('./document.js');
        const bytes = await whenFree(() => ask('readOfficeBatchDocument', batch.id, { row, progress: words => { if (turn === asked) finding.feedback.textContent = words; } }, true), () => { finding.feedback.textContent = 'The service is busy with other documents. This one is next…'; });
        return tools.verifiedDocument(bytes);
      }, async made => {
        if (turn !== asked || !alive()) { made.destroy(); return; }
        finding.feedback.textContent = '';
        view?.dispose(); pdf?.destroy(); page.replaceChildren();
        pdf = made;
        which.textContent = 'This is document ' + row + ', from row ' + numbers[row - 1] + ' of your table. It is exactly what these people get.';
        view = tools.viewer(page, pdf, template.pages, () => placed, (_page, _unread, rendered) => { if (row === 1) shown ||= rendered && !pdf.incomplete; update(); });
        await view.show(1);
      });
    }
    await open(1);
    if (alive()) status.textContent = 'Nothing has been sent yet.';
  }

  // --- what happened to each of them -----------------------------------------------------------

  async function follow(batchId) {
    const alive = enter('Send to many', 'Loading…');
    const first = await load(alive, () => ask('getOfficeBatch', batchId), () => follow(batchId));
    if (!first || !alive()) return;
    let now = first, timer, show = '', used = Date.now();
    screen(first.batch.templateName, shortText(first.batch, first.rows));
    const about = element('section', undefined, content), where = element('p', '', about), counts = element('p', '', about);
    counts.setAttribute('role', 'status');
    if (me().role === 'manager') text(about, 'Sent by', first.batch.ownerName ?? 'other software');
    const tools = actions(about), doing = action(about), sending = element('div', undefined, about);
    const filter = control(content, 'Show', 'select'), items = element('ul', undefined, content), nothing = element('p', '', content); items.className = 'documents';
    const past = element('details', undefined, content); element('summary', 'What happened so far', past);
    const events = element('ol', undefined, past), lines = new Map();
    const end = actions(content);
    button('Save this list as a table', end, () => saveTable(listTable(now.rows, now.batch.status === 'running'), now.batch.templateName + ' list'));
    const failed = button('Save the rows that did not go out', end, async () => {
      const template = await load(alive, () => call('getOfficeTemplate', { templateId: now.batch.template.id }), () => follow(batchId));
      if (template) saveTable(failedTable(now.rows, fieldsOf(template, languages)), now.batch.templateName + ' to correct');
    });
    button('Back to the list', end, () => list());
    const stop = button('Stop', tools, () => { stop.hidden = true; sure.hidden = false; no.focus(); }), sure = actions(tools);
    element('span', 'Stop sending? What was sent before can still be signed.', sure);
    button('Yes, stop', sure, () => doing.run('Stopping…', () => ask('stopOfficeBatch', batchId), next => { show_(next); where.focus(); }));
    const no = button('Keep sending', sure, () => { sure.hidden = true; stop.hidden = false; stop.focus(); });
    sure.hidden = true; where.tabIndex = -1;
    button('Refresh', tools, () => doing.run('One moment…', () => ask('getOfficeBatch', batchId), show_));
    filter.addEventListener('change', () => { show = filter.value; rows(); });

    /** Only what changed is written, so that nobody loses the place in the list. */
    function rows() {
      let visible = 0;
      for (const each of now.rows) {
        let line = lines.get(each.row);
        if (!line) { const item = element('li', undefined, items); line = { item, name: element('div', undefined, item), state: element('p', '', item) }; lines.set(each.row, line); }
        const state = stateOf(each, now.batch.status === 'running'), name = each.row + '. ' + (each.names.join(', ') || 'Deleted'), words = stateName(state) + (state === 'in_progress' && each.names.length > 1 ? ' · ' + each.signed + ' of ' + each.names.length + ' signed' : '') +
          (each.sentBefore ? ' · The same went out with another table on ' + localTime(each.sentBefore) : state === 'unsent' ? ' · ' + whyNot(each) : ''), link = each.requestStatus ? each.requestId : null;
        if (line.shape !== name + link) { line.shape = name + link; const focused = line.name.contains(document.activeElement); line.name.replaceChildren(); if (link) { const open = button(name, line.name, () => details(link)); if (focused) open.focus(); } else element('strong', name, line.name); }
        if (line.state.textContent !== words) line.state.textContent = words;
        line.item.hidden = Boolean(show && show !== state);
        if (!line.item.hidden) visible++;
      }
      nothing.textContent = visible ? '' : 'None at the moment.';
    }
    function show_(next) {
      now = next;
      const { batch } = now, found = countStates(now.rows, batch.status === 'running'), top = shortText(batch, now.rows), words = batchText(batch, localTime), sum = documentsText(batch.rows) + ': ' + found.map(({ state, count }) => count + ' ' + stateName(state).toLowerCase()).join(', ') + '.';
      if (status.textContent !== top) status.textContent = top;
      if (where.textContent !== words) where.textContent = words;
      if (counts.textContent !== sum) counts.textContent = sum;
      const states = found.map(({ state }) => state).join();
      if (filter.dataset.states !== states) {
        filter.dataset.states = states;
        filter.replaceChildren(); element('option', 'All of them', filter).value = '';
        for (const { state } of found) element('option', stateName(state), filter).value = state;
        if (!found.some(({ state }) => state === show)) show = '';
        filter.value = show;
      }
      stop.hidden = batch.status !== 'running' || !sure.hidden; if (batch.status !== 'running') sure.hidden = true;
      failed.hidden = !now.rows.some(row => row.status === 'failed' && row.content);
      events.replaceChildren(...batch.history.map(({ action, at, name }) => element('li', localTime(at) + ': ' + { confirmed: 'Confirmed and sent', stopped: 'Stopped', continued: 'Confirmed again, to send the rest', finished: 'Everything was sent that could be' }[action] + (name ? ' (' + name + ')' : ''))));
      const open = batch.status === 'running' ? 0 : sendAgain(now.rows), title = found.filter(({ state }) => state === 'unsent' || state === 'undelivered').map(({ state, count }) => state === 'unsent' ? documentsText(count) + (count === 1 ? ' has' : ' have') + ' not gone out' : 'the email of ' + documentsText(count) + ' could not be delivered').join(', and ');
      const key = title + open + '/' + now.rows.filter(row => row.sentBefore).length;
      if (sending.dataset.title !== key) { sending.dataset.title = key; sending.replaceChildren(); if (title && batch.status !== 'running') offer(batch, open, title); }
      rows();
      clearTimeout(timer);
      timer = batch.status === 'running' ? setTimeout(refresh, batch.waiting ? 60_000 : 10_000) : undefined;
    }
    /** Needs the statement again, because other documents are made. */
    function offer(batch, open, title) {
      element('h2', title[0].toUpperCase() + title.slice(1), sending);
      if (!open) { element('p', 'Their texts were erased after 30 days. Give a table with these people again.', sending); return; }
      if (!batch.mine) { element('p', 'Only ' + (batch.ownerName ?? 'the software that sent them') + ' can send ' + (open === 1 ? 'it' : 'them') + ' again.', sending); return; }
      // These people would get a second document, so they are left out unless somebody wants it.
      const before = now.rows.filter(row => row.sentBefore).length, twice = before ? element('label', undefined, sending) : null, again = twice && element('input', undefined, twice);
      if (again) { again.type = 'checkbox'; element('span', (before === open ? 'These people' : before === 1 ? 'The people of 1 of them' : 'The people of ' + before + ' of them') + ' got the same with another table since. Tick here to send it to them once more. Otherwise they are left out.', twice); }
      const label = element('label', undefined, sending), agree = element('input', undefined, label); agree.type = 'checkbox';
      element('span', confirmationMany.statement, label);
      const going = action(sending);
      const name = () => { const count = open - (again && !again.checked ? before : 0); return 'Send ' + (count === open ? open === 1 ? 'this document' : 'these ' + open + ' documents' : documentsText(count)); };
      const go = button(name(), actions(sending), () => going.run('Sending…', async () => {
        if (again && !again.checked && before === open) { again.focus(); throw { code: 'choice', message: 'Tick that you want to send the same once more. There is nothing else to send.' }; }
        if (!agree.checked) { agree.focus(); throw { code: 'choice', message: 'Tick the statement first.' }; }
        return ask('continueOfficeBatch', batchId, { body: { confirmation: { version: confirmationMany.version, accepted: true }, evenIfSentBefore: Boolean(again?.checked) } });
      }, next => { show_(next); where.focus(); }), true);
      again?.addEventListener('change', () => { go.textContent = name(); });
    }
    /** An open page that nobody uses must not keep the session alive, which ends after some time without use. */
    const using = () => { used = Date.now(); if (!timer && now.batch.status === 'running') timer = setTimeout(refresh, 1000); };
    async function refresh() {
      timer = undefined;
      if (!alive() || Date.now() - used > 5 * 60_000) return;
      // Somebody who is not looking asks for nothing.
      if (document.hidden) { timer = setTimeout(refresh, 10_000); return; }
      try { const next = await ask('getOfficeBatch', batchId); if (alive()) show_(next); }
      catch (error) { if (error.code !== 'ended' && alive()) { where.textContent = officeMessage(error); timer = setTimeout(refresh, 30_000); } }
    }
    for (const name of ['input', 'keydown', 'pointerdown', 'wheel']) document.addEventListener(name, using, { passive: true });
    leaving(() => { clearTimeout(timer); for (const name of ['input', 'keydown', 'pointerdown', 'wheel']) document.removeEventListener(name, using); });
    show_(first);
  }
  return { list: () => list(), begin, follow };
}
