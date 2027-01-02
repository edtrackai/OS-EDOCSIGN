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
 * A link works once and only for a minute, so a new one is fetched every time the screens open.
 */
export function showSigning(container, getLink, { title = 'Documents to sign', failed = 'The signing screens could not be opened.', again = 'Open again' } = {}) {
  let frame = null, origin = null, openedAt = 0, closed = false;

  function notice() {
    frame?.remove(); frame = null;
    const text = document.createElement('p'), button = document.createElement('button');
    text.textContent = failed; text.setAttribute('role', 'alert');
    button.type = 'button'; button.textContent = again;
    button.addEventListener('click', open);
    container.replaceChildren(text, button);
  }
  async function open() {
    openedAt = Date.now();
    try {
      const { url } = await getLink();
      if (closed) return;
      origin = new URL(url).origin;
      // Always a new frame: giving the old one a link that only differs after the # would not load it again.
      frame = document.createElement('iframe');
      frame.title = title;
      frame.referrerPolicy = 'no-referrer';
      Object.assign(frame.style, { display: 'block', width: '100%', height: '100%', minHeight: '40rem', border: '0' });
      frame.src = url;
      container.replaceChildren(frame);
    } catch { if (!closed) notice(); }
  }
  function receive(event) {
    // Listen only to our own frame at the address the link came from.
    if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return;
    if (event.data?.type !== 'osedocsign:session-ended') return;
    // The session ran out while the person was working: open a new one. Stop if that fails at once.
    if (Date.now() - openedAt > 30_000) void open(); else notice();
  }
  window.addEventListener('message', receive);
  void open();
  return { close() { closed = true; window.removeEventListener('message', receive); container.replaceChildren(); } };
}
