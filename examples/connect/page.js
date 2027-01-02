import { showSigning } from './osedocsign-frame.js';
const main = document.querySelector('#main'), home = document.querySelector('#home'), signing = document.querySelector('#signing');
let screens = null;
function current(button) { for (const each of [home, signing]) each.toggleAttribute('aria-current', each === button); button.setAttribute('aria-current', 'page'); }
signing.addEventListener('click', () => {
  if (screens) return;
  current(signing);
  screens = showSigning(main, async () => {
    const response = await fetch('/signing-link', { method: 'POST' });
    if (!response.ok) throw new Error('No link');
    return response.json();
  });
});
home.addEventListener('click', () => {
  screens?.close(); screens = null;
  current(home);
  const text = document.createElement('p'); text.textContent = 'This stands for your own software.'; main.replaceChildren(text);
});
