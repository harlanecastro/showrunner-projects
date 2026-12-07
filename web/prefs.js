// The user's own choices, remembered for the next productions: kept by the plugin's server (the same on every device), and in this
// browser while the server does not offer it.
const BASE = new URL('../showrunner-projects/', location.href);
const LOCAL = 'showrunner-projects:prefs';
let cached = null;

function local() {
  try { return JSON.parse(localStorage.getItem(LOCAL) || '{}'); } catch { return {}; }
}

export async function prefs() {
  if (cached) return cached;
  try {
    const response = await fetch(new URL('api/prefs', BASE));
    if (response.ok) {
      cached = await response.json();
      const saved = local();
      if (!Object.keys(cached).length && Object.keys(saved).length) await setPrefs(saved);  // the server's first time: what this browser remembered
      return cached;
    }
  } catch { /* the browser's copy */ }
  return local();
}

export async function setPrefs(fields) {
  const next = { ...(cached || local()), ...fields };
  localStorage.setItem(LOCAL, JSON.stringify(next));
  try {
    const response = await fetch(new URL('api/prefs', BASE), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) });
    if (response.ok) cached = await response.json();
  } catch { /* kept in this browser */ }
  return next;
}
