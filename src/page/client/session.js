// sessionStorage belongs to this browser tab. Storage may be disabled.
export function readTab(key, fallback = null) {
  try { return JSON.parse(sessionStorage.getItem('osdocusign:' + key)) ?? fallback; }
  catch { return fallback; }
}
export function writeTab(key, value) {
  try {
    if (value === null) sessionStorage.removeItem('osdocusign:' + key);
    else sessionStorage.setItem('osdocusign:' + key, JSON.stringify(value));
  } catch { /* The page remains usable when storage is unavailable. */ }
}
const tokens = new Map();
export function captureLink(location) {
  const key = 'token:' + location.pathname;
  const fresh = new URLSearchParams(location.hash.slice(1)).get('t');
  if (fresh) {
    if (fresh !== (tokens.get(key) || readTab(key))) {
      const oldScope=readTab('scope:' + location.pathname) ?? 'visit';
      writeTab('signature-draft:' + location.pathname + ':' + oldScope,null);
      writeTab('scope:' + location.pathname, crypto.randomUUID());
    }
    tokens.set(key, fresh);
    writeTab(key, fresh);
    history.replaceState(null, '', location.pathname + location.search);
  }
  return fresh || tokens.get(key) || readTab(key);
}

export function scopedKey(kind) {
  return kind + ':' + location.pathname + ':' + (readTab('scope:' + location.pathname) ?? 'visit');
}
export function readingKey(hash) { return scopedKey('reading') + ':' + hash; }
