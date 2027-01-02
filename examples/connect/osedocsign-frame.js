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
 * A link works once and only for a minute, so a new one is fetched every time the screens open.
 */
const WORDS = {
  title: 'Documents to sign',
  failed: 'The signing screens could not be opened.',
  ended: 'The signing screens were closed, because they were not used for a while or your access changed. Documents you saved or sent are safe.',
  again: 'Open again',
};
export function showSigning(container, getLink, words = {}, sent = () => {}) {
  const say = { ...WORDS, ...words };
  let frame = null, origin = null, closed = false;

  function notice(message) {
    const text = document.createElement('p'), button = document.createElement('button');
    text.textContent = message; text.setAttribute('role', 'alert');
    button.type = 'button'; button.textContent = say.again;
    button.addEventListener('click', open);
    frame = null;
    container.replaceChildren(text, button);
  }
  async function open() {
    frame = null;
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
    } catch { if (!closed) notice(say.failed); }
  }
  function receive(event) {
    // Listen only to our own frame, and only at the address the link came from.
    if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return;
    if (event.data?.type === 'osedocsign:session-ended') notice(say.ended);
    if (event.data?.type === 'osedocsign:sent') sent(event.data.requestId);
  }
  window.addEventListener('message', receive);
  void open();
  return { close() { closed = true; frame = null; window.removeEventListener('message', receive); container.replaceChildren(); } };
}
