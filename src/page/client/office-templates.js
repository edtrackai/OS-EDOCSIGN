import { button, content, control, element, status } from './dom.js';
import { readTab, writeTab } from './session.js';
import { asksSomething, closeBoxes } from './inputs.js';
import { blankBoxes, blankKinds, blankPeople, blanksFrom, describeBlanks, describeBoxes, localTime, officeMessage, orderOf, remindName, roleBoxes, rolesFrom, splitBoxes, titleFrom, turnsOf } from './office-logic.js';

/**
 * The screens for managers: making a template, changing it and putting it away. `office` has what these
 * screens share with the others. Nothing is saved before the last step, and what was started is kept
 * until the page closes.
 */
export function templateScreens({ call, enter, action, askFirst, load, text, whenFree, complaints, turnsControl, remindControl, leaving, busy, use }) {
  const unfinished = new Map();

  async function list(message = '') {
    const alive = enter('Templates', message || 'Documents that were set up once, with the places where people sign. Everybody who sends documents here can use them.');
    const tools = element('div', undefined, content); tools.className = 'actions';
    button(unfinished.has('new') ? 'Go on with the template you started' : 'Make a template', tools, () => edit('new'), true);
    button('Refresh', tools, () => list());
    const found = await load(alive, () => call('listOfficeTemplates'), () => list());
    if (!found || !alive()) return;
    if (!found.length) element('p', 'No templates yet. You can also make one from a draft: open it and choose Save as template.', content);
    for (const archived of [false, true]) {
      const some = found.filter(each => each.archived === archived);
      if (!some.length) continue;
      if (archived) element('h2', 'Put away', content);
      const items = element('ul', undefined, content); items.className = 'documents';
      for (const each of some) {
        const item = element('li', undefined, items);
        button(each.name, item, () => details(each.id));
        element('p', 'Version ' + each.version + ' · saved ' + localTime(each.savedAt), item);
      }
    }
  }

  /** What a template says, for reading. */
  function describe(parent, t) {
    text(parent, 'PDF file', t.filename);
    text(parent, 'Title of each document', t.title);
    if (t.message) { const line = text(parent, 'Message', t.message); line.className = 'transcript'; }
    text(parent, 'Days to sign', String(t.expiresInDays));
    text(parent, 'Remind people who have not signed', remindName(t.remindEveryDays).toLowerCase());
    const turns = turnsOf(t.roles);
    element('h2', t.roles.length === 1 ? 'Who signs' : turns === 'together' ? 'They sign in any order' : 'They sign one after another', parent);
    const roles = element('ul', undefined, parent);
    for (const role of orderOf(t.roles)) element('li', role.label + (turns === 'kept' ? ' – turn ' + role.order : ''), roles);
    element('h2', 'Where they sign', parent);
    const lines = describeBoxes(t.placement, t.roles);
    if (lines.length) { const boxes = element('ul', undefined, parent); for (const line of lines) element('li', line, boxes); }
    else element('p', 'On a page that is added at the end of the document.', parent);
    if (t.blanks?.length) {
      element('h2', 'What is filled in for each document', parent);
      const list = element('ul', undefined, parent);
      for (const line of describeBlanks(t.blanks)) element('li', line, list);
    }
  }

  async function details(templateId, message = '') {
    const alive = enter('Template', 'Loading…');
    const t = await load(alive, () => call('getOfficeTemplate', { templateId }), () => details(templateId, message));
    if (!t || !alive()) return;
    status.textContent = message || (t.archived ? 'This template was put away. Nobody can use it until you take it back.' : 'Changing it makes a new version, and everybody gets that one. Documents that were already made from it stay as they are. If nobody may use it any more, put it away.');
    const about = element('section', undefined, content);
    element('h2', t.name, about);
    text(about, 'Version', t.version + ', saved ' + localTime(t.savedAt));
    if (t.reference) text(about, 'Name that your software uses for it', t.reference);
    describe(about, t);
    const change = element('div', undefined, about); change.className = 'actions';
    const doing = action(about);
    const move = name => doing.run('Saving…', () => call(name, { templateId }), () => details(templateId, name === 'archiveOfficeTemplate' ? 'The template was put away. Nobody can use it until you take it back.' : 'The template can be used again.'));
    if (t.archived) button('Take it back', change, () => move('restoreOfficeTemplate'), true);
    else {
      let asked = false;
      button('Use it for a document', change, () => doing.run('', async () => {
        if (!busy() || asked) return;
        asked = true;
        throw { code: 'choice', message: 'You already started another document. Choose Use it for a document again if this one should replace it.' };
      }, () => use(t)), true);
      button('Change this template', change, () => edit(t.id, { ...t, baseVersion: t.version, message: t.message ?? '' }));
      askFirst(change, 'Put it away', 'Nobody can use it until somebody takes it back. Put it away?', 'Yes, put it away', () => move('archiveOfficeTemplate'));
    }
    button('Back to templates', change, () => list());
  }

  const blank = () => ({ name: '', title: '', message: '', expiresInDays: 14, roles: [{ label: '', order: 1 }], blanks: [], placement: { mode: 'signature_page' } });
  /** `from` is the saved template, or what a draft gives. Work that was left unfinished on the same version goes on. */
  function edit(id, from = blank(), fresh = false) {
    const kept = fresh ? undefined : unfinished.get(id);
    const resumed = kept && kept.baseVersion === from.baseVersion;
    const draft = resumed ? kept : { ...from, id, from, blanks: from.blanks ?? [], blanksTaken: (from.blanks ?? []).map(each => each.key), roles: orderOf(from.roles), together: turnsOf(from.roles), taken: from.roles.map(role => role.key).filter(Boolean), tab: crypto.randomUUID() };
    form(draft, resumed);
  }
  function form(draft, resumed = false) {
    const { id, from } = draft;
    // Leaving the screen before stores what was typed there, so this comes first.
    enter(from.baseVersion ? 'Change the template' : 'New template', 'Nothing is saved until the last step.');
    unfinished.set(id, draft);
    let note;
    if (resumed) {
      note = element('div', undefined, content); note.className = 'actions';
      element('span', 'What you started is still here.', note);
      button('Start again', note, () => { leaving(null); unfinished.delete(id); edit(id, from, true); });
    }
    const page = element('form', undefined, content);
    page.noValidate = true;
    const about = element('section', undefined, page);
    element('h2', '1. The template', about);
    const name = control(about, 'Name of the template, for you and your colleagues'); name.maxLength = 200; name.value = draft.name;
    const file = control(about, 'PDF file, up to 20 MB', 'input', 'file');
    file.accept = 'application/pdf,.pdf';
    const chosen = element('p', draft.file ? 'Chosen: ' + draft.file.name : draft.documentId ? 'The PDF is ' + draft.filename + ' unless you choose another one.' : '', about);
    file.addEventListener('change', () => {
      if (!file.files[0]) return;
      draft.file = file.files[0]; draft.uploadKey = crypto.randomUUID();
      chosen.textContent = 'Chosen: ' + draft.file.name;
      for (const field of [name, title]) if (!field.value.trim()) field.value = titleFrom(draft.file.name);
    });

    const group = element('section', undefined, page);
    element('h2', '2. Who signs', group);
    element('p', 'Name the part each person plays, for example Landlord or Tenant. Who that is gets filled in for each document.', group);
    const rows = element('div', undefined, group), inputs = [];
    const keep = () => { draft.roles = draft.roles.map((role, index) => ({ ...role, label: inputs[index].value })); };
    function show() {
      rows.replaceChildren(); inputs.length = 0;
      draft.roles.forEach((role, index) => {
        const box = element('fieldset', undefined, rows);
        element('legend', 'Role ' + (index + 1), box);
        const label = control(box, 'What this person is'); label.maxLength = 200; label.value = role.label;
        inputs.push(label);
        if (role.was) element('p', 'In the draft this is ' + role.was + '. The template does not keep that name.', box);
        if (draft.roles.length > 1) {
          const change = element('div', undefined, box); change.className = 'actions';
          if (index) button('Move role ' + (index + 1) + ' up', change, () => { keep(); draft.roles.splice(index - 1, 0, ...draft.roles.splice(index, 1)); turns.moved(); show(); inputs[index - 1].focus(); });
          button('Remove role ' + (index + 1), change, () => { keep(); draft.roles.splice(index, 1); show(); inputs[Math.max(0, index - 1)].focus(); });
        }
      });
      add.hidden = draft.roles.length >= 20;
    }
    const add = button('Add another role', group, () => { keep(); draft.roles.push({ label: '' }); show(); inputs.at(-1).focus(); });
    show();
    const turns = turnsControl(group, draft.together);

    const filling = element('section', undefined, page);
    element('h2', '3. What is filled in for each document', filling);
    element('p', 'Name what changes from one document to the next, for example an address or a rent. Whoever uses the template fills it in, and it is printed on the PDF before anybody signs. You can leave this out.', filling);
    const blankRows = element('div', undefined, filling), blankInputs = [];
    const keepBlanks = () => { draft.blanks = draft.blanks.map((each, index) => ({ ...each, ...blankInputs[index].read() })); };
    function showBlanks() {
      blankRows.replaceChildren(); blankInputs.length = 0;
      draft.blanks.forEach((each, index) => {
        const box = element('fieldset', undefined, blankRows);
        element('legend', 'Blank ' + (index + 1), box);
        const label = control(box, 'What is filled in here'); label.maxLength = 200; label.value = each.label;
        const grid = element('div', undefined, box); grid.className = 'grid';
        const kind = control(grid, 'Kind', 'select');
        for (const [value, words] of Object.entries(blankKinds)) element('option', words, kind).value = value;
        kind.value = each.kind;
        const symbol = control(grid, 'Printed in front of the amount, for example £'); symbol.maxLength = 5; symbol.value = each.symbol ?? '';
        const size = control(grid, 'Text size (6 to 24)', 'input', 'number'); size.min = '6'; size.max = '24'; size.step = 'any'; size.value = String(each.size);
        const must = element('label', undefined, box), required = element('input', undefined, must);
        required.type = 'checkbox'; required.checked = each.required; element('span', 'It has to be filled in', must);
        const fits = () => { symbol.parentElement.hidden = kind.value !== 'money'; };
        kind.addEventListener('change', fits); fits();
        blankInputs.push({ label, size, read: () => ({ label: label.value, kind: kind.value, symbol: symbol.value, size: size.valueAsNumber, required: required.checked }) });
        const change = element('div', undefined, box); change.className = 'actions';
        button('Remove blank ' + (index + 1), change, () => { keepBlanks(); draft.blanks.splice(index, 1); showBlanks(); (blankInputs[Math.max(0, index - 1)]?.label ?? addBlank).focus(); });
      });
      addBlank.hidden = draft.blanks.length >= 50;
    }
    const addBlank = button('Add a blank', filling, () => { keepBlanks(); draft.blanks.push({ label: '', kind: 'text', required: true, size: 11, boxes: [] }); showBlanks(); blankInputs.at(-1).label.focus(); });
    showBlanks();

    const extra = element('section', undefined, page);
    element('h2', '4. What each document starts with', extra);
    element('p', from.fromDraft ? 'Check these two: they come from the draft and may contain names.' : 'Whoever uses the template can change this for each document.', extra);
    const title = control(extra, 'Title of each document'); title.maxLength = 200; title.value = draft.title;
    const message = control(extra, 'Message (you can leave this empty)', 'textarea'); message.maxLength = 2000; message.rows = 4; message.value = draft.message;
    const days = control(extra, 'Days to sign (1 to 90)', 'input', 'number'); days.min = '1'; days.max = '90'; days.step = '1'; days.value = String(draft.expiresInDays);
    const remind = remindControl(extra, draft.remindEveryDays);

    function store() {
      keep(); keepBlanks();
      Object.assign(draft, { name: name.value, title: title.value, message: message.value, expiresInDays: days.valueAsNumber, remindEveryDays: remind.value(), together: turns.value() });
    }
    const stop = new AbortController();
    leaving(() => { store(); stop.abort(); });
    const problem = complaints();
    const next = element('section', undefined, page);
    const doing = action(next);
    const go = button('Next: where they sign', next, () => page.requestSubmit(), true);
    page.addEventListener('submit', event => {
      event.preventDefault();
      if (go.getAttribute('aria-disabled') === 'true') return;
      store();
      problem.clear(); doing.feedback.textContent = '';
      const first = missing();
      if (first) { problem.show(...first); return; }
      draft.roles = rolesFrom(draft.roles, draft.together, draft.taken);
      draft.taken = [...new Set([...draft.taken, ...draft.roles.map(role => role.key)])];
      draft.placement = roleBoxes(draft.placement, draft.roles);
      draft.blanks = blanksFrom(draft.blanks, draft.blanksTaken);
      draft.blanksTaken = [...new Set([...draft.blanksTaken, ...draft.blanks.map(each => each.key)])];
      const lock = on => { go.setAttribute('aria-disabled', String(on)); for (const part of [about, group, filling, extra, ...(note ? [note] : [])]) part.inert = on; };
      lock(true);
      let unreadable = null;
      doing.run('Checking the PDF. This can take a moment…', async () => {
        if (!draft.file) return;
        const chosenFile = draft.file;
        try {
          const made = await whenFree(() => call('uploadOfficeDocument', { query: '?filename=' + encodeURIComponent(chosenFile.name.slice(0, 200)), body: new Blob([chosenFile], { type: 'application/pdf' }), key: draft.uploadKey, signal: stop.signal }), () => { doing.feedback.textContent = 'Other documents are being uploaded. Yours is next…'; });
          if (stop.signal.aborted) throw { code: 'left' };
          // On pages of the same size the boxes are a good start. They have to be looked at again.
          if (JSON.stringify(made.pages) !== JSON.stringify(draft.pages)) Object.assign(draft, { placement: { mode: 'signature_page' }, blanks: draft.blanks.map(each => ({ ...each, boxes: [] })) });
          Object.assign(draft, { documentId: made.id, filename: made.filename, pages: made.pages, file: undefined, look: true });
        } catch (error) { if (/^document_/.test(error?.code)) unreadable = error; throw error; }
      }, () => where(draft)).finally(() => {
        lock(false);
        if (unreadable && page.isConnected) { doing.feedback.textContent = ''; problem.show(file, officeMessage(unreadable)); }
      });
    });
    function missing() {
      if (!draft.name.trim()) return [name, 'Give the template a name.'];
      if (!draft.file && !draft.documentId) return [file, 'Choose a PDF file first.'];
      if (draft.file?.size > 20 * 1024 * 1024) return [file, 'This file is larger than 20 MB. Choose a smaller PDF.'];
      for (const [index, label] of inputs.entries()) if (!label.value.trim()) return [label, 'Say what person ' + (index + 1) + ' is, for example Tenant.'];
      for (const [index, { label, size }] of blankInputs.entries()) {
        if (!label.value.trim()) return [label, 'Say what is filled in at blank ' + (index + 1) + ', or remove it.'];
        if (!(size.valueAsNumber >= 6 && size.valueAsNumber <= 24)) return [size, 'Choose a text size between 6 and 24.'];
      }
      if (!draft.title.trim()) return [title, 'Give the documents a title.'];
      if (!Number.isInteger(draft.expiresInDays) || draft.expiresInDays < 1 || draft.expiresInDays > 90) return [days, 'Choose between 1 and 90 days.'];
      return null;
    }
  }

  const complete = draft => draft.placement.mode === 'fields' && draft.roles.every(role => draft.placement.fields.some(box => box.signer === role.key && box.type === 'signature')) && draft.blanks.every(each => each.boxes.length);
  function where(draft) {
    enter('Where do they sign?', 'Put boxes on the document for each role, or let the service add a page for the signatures at the end.' + (draft.blanks.length ? ' What is filled in gets its boxes on the document either way.' : ''));
    const choices = element('div', undefined, element('section', undefined, content)); choices.className = 'actions';
    if (complete(draft) && !draft.look) button('Keep the boxes as they are', choices, () => review(draft), true);
    button('Put boxes on the document', choices, () => placeBoxes(draft), !complete(draft) || draft.look);
    // A page at the end would silently take away what the signers are asked for.
    if (asksSomething(draft.placement)) element('p', 'The signers fill something in on this document, so they also sign in boxes. Delete those boxes first if you want a signature page instead.', choices);
    else button('Add a signature page at the end', choices, () => { draft.placement = { mode: 'signature_page' }; if (draft.blanks.length) placeBoxes(draft, true); else review(draft); });
    button('Back to the details', choices, () => form(draft));
  }
  /** With `atEnd`, only the blanks get boxes. */
  async function placeBoxes(draft, atEnd = false) {
    const alive = enter('Put boxes on the document', 'Loading the document…');
    const { tab } = draft;
    const opened = await load(alive, async () => {
      const { placement } = await import('./place.js');
      // The placing page knows people. Here each role stands in for one, and the boxes stay in this page.
      const people = [...(atEnd ? [] : draft.roles.map(role => ({ id: role.key, key: role.key, name: role.label, order: role.order }))), ...blankPeople(draft.blanks)];
      const placed = () => [...(draft.placement.mode === 'fields' ? draft.placement.fields : []), ...blankBoxes(draft.blanks)];
      const asked = draft.placement.inputs?.map(input => ({ ...input, signerId: input.signer }));
      const view = () => ({ revision: 0, title: draft.title, signers: people, pages: draft.pages, expiresAt: null,
        placement: placed().length ? { mode: 'fields', fields: placed().map((box, index) => ({ ...box, id: String(index), signerId: box.signer })), ...(asked ? { inputs: asked } : {}) } : { mode: 'signature_page' } });
      return placement(async (name, body) => {
        if (name === 'openPlacement') return view();
        if (name === 'readPlacementDocument') return call('readOfficeDocument', { documentId: draft.documentId, progress: message => { status.textContent = message; } });
        if (name === 'keepPlacement') return call('openOffice');
        Object.assign(draft, splitBoxes(body.placement, draft.blanks), { look: false });
        return view();
      }, { key: tab, active: alive, intro: atEnd ? 'Choose where each text is printed. People sign on a page at the end.' : 'Choose where each role signs' + (draft.blanks.length ? ' and where each text is printed.' : '.') + ' The people are filled in later, for each document.' + (draft.blanks.length ? ' Put the bottom edge of a text on its dotted line.' : ''), saved: () => { if (alive()) return review(draft); } });
    }, () => placeBoxes(draft, atEnd));
    if (!opened) return;
    if (!alive()) { opened.dispose(); return; }
    leaving(() => {
      opened.dispose();
      // Boxes that were not saved yet stay with the template that was started.
      const { fields, asks = {} } = readTab('placement:' + tab) ?? {};
      writeTab('placement:' + tab, null);
      if (fields?.length) Object.assign(draft, splitBoxes(closeBoxes(fields, asks).placement, draft.blanks));
    });
    const back = element('div', undefined, content); back.className = 'actions';
    button('Back', back, () => where(draft));
  }

  function review(draft) {
    enter('Check and save the template', 'It is not saved yet.');
    const about = element('section', undefined, content);
    element('h2', draft.name, about);
    describe(about, draft);
    if (draft.blanks.length) element('p', 'The service refuses a box for a text that covers words of the document. It cannot read words in a picture, such as a scan, so check those yourself.', about);
    const change = element('div', undefined, about); change.className = 'actions';
    button('Change the details', change, () => form(draft));
    button('Change where they sign', change, () => where(draft));
    const last = element('section', undefined, content);
    element('p', 'The PDF, the title, the message and the names of the blanks are kept for good, also when the template is put away. Check that there are no personal details in them that may have to be deleted one day.', last);
    const doing = action(last);
    button('Save the template', last, () => {
      if (change.inert) return;
      change.inert = true;
      doing.run('Saving…', async () => {
        const body = { name: draft.name, documentId: draft.documentId, title: draft.title, expiresInDays: draft.expiresInDays, ...(draft.remindEveryDays ? { remindEveryDays: draft.remindEveryDays } : {}), ...(draft.message.trim() ? { message: draft.message } : {}),
          roles: draft.roles.map(({ key, label, order }) => ({ key, label, order })), placement: draft.placement, ...(draft.blanks.length ? { blanks: blanksFrom(draft.blanks) } : {}), ...(draft.baseVersion ? { baseVersion: draft.baseVersion } : {}) };
        // The same template again gives the same version, also when the first answer was lost.
        const shape = JSON.stringify(body);
        if (draft.shape !== shape) { draft.shape = shape; draft.key = crypto.randomUUID(); }
        try {
          const made = await whenFree(() => call(draft.baseVersion ? 'saveOfficeTemplate' : 'createOfficeTemplate', { templateId: draft.baseVersion ? draft.id : '', body, key: draft.key }), () => { doing.feedback.textContent = 'The service is busy with other documents. Yours is next…'; });
          if (unfinished.get(draft.id) === draft) unfinished.delete(draft.id);
          return made;
        } catch (error) {
          if (error.code === 'template_changed' && !last.querySelector('.newest')) button('See the newest version', last, () => details(draft.id)).className = 'newest';
          throw error;
        }
      }, made => details(made.id, 'Saved as version ' + made.version + '. It can be used for new documents.')).finally(() => { change.inert = false; });
    }, true);
  }

  return { list, edit };
}
