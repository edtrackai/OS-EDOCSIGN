import { people as routes } from './sign-in-routes.js';
import { button, content, control, element, forgetMessages } from './dom.js';
import { addDevice, useDevice } from './sign-in-device.js';
import { localTime } from './office-logic.js';

/** Who can sign in here. Only for managers, and every change needs their device within the last ten minutes. */
export function peopleScreen({ call, enter, action, askFirst, load, me }) {
  const ask = (name, memberId = '', body = {}) => call({ ...routes[name], path: routes[name].path.replace(':memberId', encodeURIComponent(memberId)) }, { body });

  /** Does the work, and when the service wants to know who is there, asks for the device and does it again. The person presses a button for it, because some browsers open their own window only then. */
  const confirmed = (parent, feedback, work) => async () => {
    const busy = feedback.textContent;
    try { return await work(); } catch (error) { if (error?.code !== 'confirmation_required') throw error; }
    feedback.textContent = '';
    const box = element('div', undefined, parent); box.setAttribute('role', 'group');
    const words = element('p', 'Confirm with your device that it is you.', box), buttons = element('div', undefined, box); buttons.className = 'actions';
    try {
      await new Promise((resolve, reject) => {
        button('Confirm with this device', buttons, async event => {
          event.target.disabled = true;
          try { await useDevice('startConfirmation', 'confirmWithDevice'); resolve(); } catch (error) { reject(error); }
        }, true).focus();
        button('Cancel', buttons, () => reject({ code: 'cancelled', message: 'Nothing was changed.' }));
        words.className = 'transcript';
      });
    } finally { box.remove(); }
    feedback.textContent = busy;
    return work();
  };

  /** The setup code is not kept anywhere, so it stays until the person goes on. */
  function showCode(name, code) {
    enter('Setup code for ' + name, '');
    const box = element('section', undefined, content), line = element('p', undefined, box);
    line.className = 'setup-code';
    element('strong', code.slice(0, 5) + '-' + code.slice(5), line);
    element('p', 'Give this code to ' + name + ' in person or by phone, not by email. It is shown only once.', box);
    element('p', name + ' opens ' + location.origin + ', gets a code by email, and then types this one. It works for 24 hours.', box);
    button('I have passed it on', content, () => list(), true).focus();
  }

  async function list(message = '') {
    const alive = enter('People', message || 'Everybody who can sign in here for ' + me.accountName + '.');
    const found = await load(alive, () => call(routes.listPeople), () => list());
    if (!found || !alive()) return;
    const items = element('ul', undefined, content); items.className = 'documents people';
    for (const person of found.data) {
      const self = person.id === me.person.id, manager = person.role === 'manager', item = element('li', undefined, items);
      element('strong', person.name + (self ? ' (you)' : ''), item);
      element('p', person.email + ' · ' + person.role + (manager ? ' · ' + (person.devices === 0 ? 'no device yet' : person.devices === 1 ? '1 device' : person.devices + ' devices') : '') + ' · added ' + localTime(person.addedAt), item);
      const tools = element('div', undefined, item); tools.className = 'actions';
      const change = action(item), named = node => { for (const each of node.querySelectorAll('button')) each.setAttribute('aria-label', each.textContent + ', ' + person.name); };
      const run = (work, next) => { forgetMessages(); return change.run('One moment…', confirmed(item, change.feedback, work), next); };
      if (self) {
        button('Set up another device', tools, () => run(() => addDevice(undefined, me.person.id), () => list('This device is set up for you.')));
        continue;
      }
      if (manager) {
        askFirst(tools, 'New device', 'Take away the devices of ' + person.name + ' and give out a new setup code? They are signed out at once.', 'Yes, give out a code', () => run(() => ask('newPersonDevice', person.id), made => showCode(person.name, made.setupCode)));
        askFirst(tools, 'Make sender', person.name + ' then sees only documents they made, and is signed out at once.', 'Yes, make sender', () => run(() => ask('changePersonRole', person.id, { role: 'sender' }), () => list(person.name + ' is a sender now.')));
      } else askFirst(tools, 'Make manager', 'Managers see all documents of ' + me.accountName + ' and can add and remove people. ' + person.name + ' is signed out at once and needs a setup code.', 'Yes, make manager',
        () => run(() => ask('changePersonRole', person.id, { role: 'manager' }), made => showCode(person.name, made.setupCode)));
      askFirst(tools, 'Remove', 'Remove ' + person.name + '? They are signed out at once and cannot sign in again. Their documents stay, and managers can see them. Links that were already sent for signing go on working.', 'Yes, remove',
        () => run(() => ask('removePerson', person.id), () => list(person.name + ' was removed.')), 'Keep this person');
      named(tools);
    }

    const form = element('form', undefined, element('section', undefined, content)); form.noValidate = true;
    element('h2', 'Add somebody', form);
    const name = control(form, 'Name'), email = control(form, 'Email address', 'input', 'email'), role = control(form, 'Role', 'select');
    name.autocomplete = email.autocomplete = 'off'; name.maxLength = 200; email.maxLength = 254;
    for (const [value, label] of [['sender', 'Sender'], ['manager', 'Manager']]) element('option', label, role).value = value;
    const what = element('p', undefined, form), explain = () => { what.textContent = role.value === 'manager' ? 'Managers see all documents of ' + me.accountName + ' and can add and remove people.' : 'Senders see only the documents they made.'; };
    role.addEventListener('change', explain); explain();
    const actions = element('div', undefined, form); actions.className = 'actions';
    const go = element('button', 'Add', actions); go.type = 'submit'; go.className = 'primary';
    element('p', 'A name or an address cannot be changed later. Remove the person and add them again.', form);
    const adding = action(form);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const input = { name: name.value.trim(), email: email.value.trim(), role: role.value };
      forgetMessages();
      adding.run('One moment…', confirmed(form, adding.feedback, () => ask('addPerson', '', input)), made => made.setupCode ? showCode(input.name, made.setupCode)
        : list(input.name + ' can sign in now at ' + location.origin + ' with the address ' + input.email + '.'));
    });
  }
  return () => list();
}
