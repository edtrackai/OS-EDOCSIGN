import { element, button } from './dom.js';

// Somebody who presses Next twice, or holds the key, must not sign or agree with the second press.
const STILL_MS = 600;

/** Says at the bottom of the screen what comes next, and takes people there. It never signs anything. */
export function nextBar(parent) {
  const bar = element('div', undefined, parent); bar.className = 'next-bar';
  bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'What comes next');
  const text = element('p', '', bar); text.id = 'next-step';
  let step, ready = false, busy = false, moved = -Infinity, led;
  const seen = new Map();
  const go = button('Next', bar, () => { step?.go(); led = document.activeElement; moved = performance.now(); }, true); go.setAttribute('aria-describedby', text.id);
  function place() { bar.classList.toggle('away', Boolean(busy || seen.get('always') || (ready && seen.get('ready')))); }
  const watches = [];
  // The time of the press counts, not the time when a busy page gets to it.
  function tooSoon(event) {
    const pressed = event.target.closest?.('button.primary, input[type=checkbox]');
    if (!pressed || bar.contains(pressed)) return;
    if (event.type === 'keydown' ? event.repeat && event.key === 'Enter' : pressed === led && event.timeStamp - moved < STILL_MS) { event.preventDefault(); event.stopImmediatePropagation(); }
  }
  for (const type of ['click', 'keydown']) document.addEventListener(type, tooSoon, true);
  return {
    /** The first step that is still missing, or the last one when nothing is. While something is sent there is no step. */
    show(next, isReady, isBusy) { step = next; ready = isReady; busy = isBusy; if (text.textContent !== next.message) text.textContent = next.message; place(); },
    /** Out of the way while `node` is on the screen: always, or only once everything is ready. */
    awayFor(node, when) {
      if (!('IntersectionObserver' in window)) return;
      const watch = new IntersectionObserver(entries => { seen.set(when, entries.at(-1).isIntersecting); place(); });
      watch.observe(node); watches.push(watch);
    },
    remove() {
      for (const type of ['click', 'keydown']) document.removeEventListener(type, tooSoon, true);
      for (const watch of watches) watch.disconnect();
      bar.remove();
    },
  };
}
