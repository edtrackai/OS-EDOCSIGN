/**
 * Shows the OS-EDOCSIGN office screens inside your own page. Copy this file into your software;
 * it runs in the browser and needs nothing else.
 *
 *   import { showSigning } from './osedocsign-frame.js';
 *   const screens = showSigning(document.querySelector('#signing'), async () => {
 *     const response = await fetch('/signing-link', { method: 'POST' });   // your own server
 *     if (!response.ok) throw new Error('No link');
 *     return response.json();                                             // { url }
 *   });
 *   screens.close();   // when the person leaves the page
 *
 * A fourth argument, `requestId => …`, is called when a document was sent. Use it only to refresh your page:
 * whether it was sent and signed is what your server hears from the signing service.
 *
 * With `confirmEveryMinutes` in the link, give a fifth argument. Your server then has to say again and again that the
 * person still has access. If it answers 401 or 403, the screens are removed:
 *   { confirmEveryMinutes: 15, keepOpen: () => fetch('/signing-open', { method: 'POST' }) }
 *
 * A link works once and only for a minute, so a new one is fetched every time the screens open.
 */
const WORDS = {
  title: 'Documents to sign',
  failed: 'The signing screens could not be opened.',
  ended: 'The signing screens were closed, because they were not used for a while or your access changed. Documents you saved or sent are safe.',
  again: 'Open again',
  // Instead of a browser's grey face. {page} is the address of this page.
  blocked: 'The signing screens did not answer here. For whoever runs this software: add {page} to the setting OFFICE_FRAME_ORIGINS of the signing service and start it again. '
    + 'If it is there already, check that the service is running, and that the Content-Security-Policy of this page lets the screens in.',
};
export function showSigning(container, getLink, words = {}, sent = () => {}, { confirmEveryMinutes = 15, keepOpen } = {}) {
  const say = { ...WORDS, ...words };
  let frame = null, origin = null, closed = false, opened = false, blocked = null;

  function notice(message) {
    const text = document.createElement('p'), button = document.createElement('button');
    text.textContent = message; text.setAttribute('role', 'alert');
    button.type = 'button'; button.textContent = say.again;
    button.addEventListener('click', open);
    frame = null;
    container.replaceChildren(text, button);
  }
  async function open() {
    frame = null; opened = false;
    container.replaceChildren();
    try {
      const { url } = await getLink();
      if (closed) return;
      origin = new URL(url).origin;
      // Always a new frame: giving the old one a link that only differs after the # would not load it again.
      frame = document.createElement('iframe');
      frame.title = say.title;
      frame.referrerPolicy = 'no-referrer';
      Object.assign(frame.style, { display: 'block', width: '100%', height: '100%', minHeight: '40rem', border: '0' });
      frame.src = url;
      container.replaceChildren(frame);
      if (/[#&]tells=1$/.test(url)) watch(frame);
    } catch (error) { console.warn('The link for the signing screens did not come:', error); if (!closed) notice(say.failed); }
  }
  /** A page cannot see that the browser refused to show a frame. But a service from 0.17.0 says so in its link that its screens tell when they are there. */
  function watch(mine) {
    setTimeout(() => {
      if (frame !== mine || opened) return;
      blocked = document.createElement('p');
      blocked.textContent = say.blocked.replace('{page}', location.origin); blocked.setAttribute('role', 'alert');
      mine.style.display = 'none'; // it stays, for a slow connection
      container.append(blocked);
    }, 6000);
  }
  function show() {
    opened = true;
    blocked?.remove();
    frame.style.display = 'block';
  }
  function receive(event) {
    // Listen only to our own frame, and only at the address the link came from.
    if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return;
    if (event.data?.type === 'osedocsign:opened') show();
    if (event.data?.type === 'osedocsign:session-ended') notice(say.ended);
    if (event.data?.type === 'osedocsign:sent') sent(event.data.requestId);
  }
  // Three times in each period, so that one lost answer does not close the screens.
  const timer = keepOpen && setInterval(async () => {
    const asked = frame;
    if (!asked) return;
    const status = await Promise.resolve().then(keepOpen).then(response => response?.status, () => 0);
    if (frame === asked && (status === 401 || status === 403)) notice(say.ended);
  }, confirmEveryMinutes * 60_000 / 3);
  window.addEventListener('message', receive);
  void open();
  return { close() { closed = true; frame = null; clearInterval(timer); window.removeEventListener('message', receive); container.replaceChildren(); } };
}
