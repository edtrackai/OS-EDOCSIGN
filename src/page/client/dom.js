export const heading = document.querySelector('#heading');
export const status = document.querySelector('#status');
export const content = document.querySelector('#content');

/** @param {string} tag @param {string} [text] @param {HTMLElement} [parent] */
export function element(tag, text, parent) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  parent?.append(node);
  return node;
}
export function button(text, parent, action, primary = false) {
  const node = element('button', text, parent);
  node.type = 'button';
  if (primary) node.className = 'primary';
  node.addEventListener('click', action);
  return node;
}
export function control(parent, label, tag = 'input', type = 'text') {
  const wrapper = element('label', label, parent);
  const node = element(tag, undefined, wrapper);
  if (tag === 'input') node.type = type;
  return node;
}
/** Puts the focus on a field and the field in the middle of the screen, clear of the bar at the bottom. */
export function goTo(node) { node.focus({ preventScroll: true }); node.scrollIntoView({ block: 'center' }); }
/** Takes away what was said about an earlier try, also in other parts of the page. */
export function forgetMessages() { for (const node of content.querySelectorAll('[role=alert]')) node.textContent = ''; }
export function screen(title, message) {
  content.replaceChildren();
  heading.textContent = title;
  document.title = title;
  status.textContent = message;
  heading.focus();
}
