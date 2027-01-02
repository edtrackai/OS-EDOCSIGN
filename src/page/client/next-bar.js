import { element, button } from './dom.js';

/** Says at the bottom of the screen what comes next, and takes people there. It never signs anything. */
export function nextBar(parent) {
  const bar = element('div', undefined, parent); bar.className = 'next-bar';
  bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'What comes next');
  const text = element('p', '', bar); text.id = 'next-step';
  let step, ready = false, busy = false;
  const seen = new Map();
  const go = button('Next', bar, () => step?.go(), true); go.setAttribute('aria-describedby', text.id);
  function place() { bar.classList.toggle('away', Boolean(busy || seen.get('always') || (ready && seen.get('ready')))); }
  const watches = [];
  return {
    /** The first step that is still missing, or the last one when nothing is. While something is sent there is no step. */
    show(next, isReady, isBusy) { step = next; ready = isReady; busy = isBusy; if (text.textContent !== next.message) text.textContent = next.message; place(); },
    /** Out of the way while `node` is on the screen: always, or only once everything is ready. */
    awayFor(node, when) {
      if (!('IntersectionObserver' in window)) return;
      const watch = new IntersectionObserver(entries => { seen.set(when, entries.at(-1).isIntersecting); place(); });
      watch.observe(node); watches.push(watch);
    },
    remove() { for (const watch of watches) watch.disconnect(); bar.remove(); },
  };
}
