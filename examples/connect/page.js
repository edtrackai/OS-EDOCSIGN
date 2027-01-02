import { showSigning } from './osedocsign-frame.js';
const main = document.querySelector('#main'), [home, record, signing] = ['#home', '#record', '#signing'].map(id => document.querySelector(id));
let screens = null;
/** Leaves what is shown now, and marks where the person is. */
function go(button) {
  screens?.close(); screens = null;
  for (const each of [home, record, signing]) each.toggleAttribute('aria-current', each === button);
  button.setAttribute('aria-current', 'page');
  main.replaceChildren();
}
function add(parent, name, text) { const made = document.createElement(name); made.textContent = text; parent.append(made); return made; }
function show(container, path, sent) {
  screens = showSigning(container, async () => {
    const response = await fetch(path, { method: 'POST' });
    if (!response.ok) throw new Error('No link');
    return response.json();
  }, {}, sent, { confirmEveryMinutes: 15, keepOpen: () => fetch('/signing-open', { method: 'POST' }) });
}
signing.addEventListener('click', () => { if (screens && signing.hasAttribute('aria-current')) return; go(signing); show(main, '/signing-link'); });
home.addEventListener('click', () => { go(home); add(main, 'p', 'This stands for your own software.'); });
// A record of your software, with buttons that open the screens with the document ready.
record.addEventListener('click', () => {
  go(record);
  const note = add(main, 'p', 'Flat 4. What should the tenant sign?'), buttons = add(main, 'p', ''), frame = add(main, 'div', '');
  for (const [name, path] of [['Send the lease for signing', '/records/flat-4/lease'], ['Send the handover report for signing', '/records/flat-4/report']])
    add(buttons, 'button', name).addEventListener('click', () => {
      screens?.close();
      // This is only for the person in front of the screen. Your records change when your server hears it from the signing service.
      show(frame, path, () => { note.textContent = 'Flat 4. The document was sent.'; });
    });
});
