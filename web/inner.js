// Showrunner Projects, inside the Showrunner page: a "Project" selector in the new production dialog.
// install(api) receives the Showrunner's own api object (the same module instance its pages use).
import { t } from './i18n.js';
import { prefs } from './prefs.js';

const BASE = new URL('../showrunner-projects/', location.href);
const LAST = 'showrunner-projects:last';
// The Showrunner's markup this relies on, in one place: if it changes, the selector does not appear and nothing else changes.
const SEL = { root: 'overlay-root', kindTile: '.kinds [data-kind]', dialog: '.modal-back', modal: '.modal', name: '.modal > input.input', actions: '.actions' };

async function json(path, options) {
  const response = await fetch(new URL(path, BASE), options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `${response.status} ${response.statusText}`);
  return data;
}

export function install(api, showrunner = {}) {
  if (window.__srProjects) return;
  window.__srProjects = true;
  if (showrunner.state && showrunner.actions) {
    import('./previews.js').then(module => module.install(showrunner)).catch(error => console.error('[showrunner-projects] previews', error));
  }
  let armed = 0;  // when a format tile was clicked: the next name dialog is a new production's
  let chosen = '';

  document.addEventListener('click', event => { if (event.target.closest?.(SEL.kindTile)) armed = Date.now(); }, true);

  async function enhance(back) {
    if (back.dataset.srProjects || Date.now() - armed > 4000) return;
    const modal = back.querySelector(SEL.modal), name = back.querySelector(SEL.name), actions = modal?.querySelector(SEL.actions);
    if (!modal || !name || !actions) return;
    back.dataset.srProjects = '1';
    armed = 0;
    chosen = '';
    let projects = [];
    try { projects = (await json('api/projects')).projects; } catch (error) { console.warn('[showrunner-projects]', error); return; }
    if (!projects.length || !back.isConnected) return;
    const row = document.createElement('label');
    row.className = 'sr-projects wangp-ptbr-skip';
    row.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin:12px 0 4px;font-size:13px;opacity:.9';
    row.innerHTML = '<span></span><select class="input"></select>';
    row.querySelector('span').textContent = t('Project');
    const select = row.querySelector('select');
    select.add(new Option(t('None'), ''));
    for (const project of projects) select.add(new Option(project.name, project.id));
    const last = localStorage.getItem(LAST);
    select.value = projects.some(project => project.id === last) ? last : '';
    chosen = select.value;
    select.addEventListener('change', () => { chosen = select.value; localStorage.setItem(LAST, chosen); });
    select.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); name.focus(); } });
    actions.before(row);
  }

  const root = document.getElementById(SEL.root) || document.body;
  new MutationObserver(() => root.querySelectorAll(SEL.dialog).forEach(enhance)).observe(root, { childList: true, subtree: true });

  // The Board's time estimate says nothing before the first take ("Time estimate after the first take"): hide that line,
  // in English or translated. A real estimate ("about 12 min") still shows.
  const NO_ESTIMATE = /^(Time estimate after the first take|Estimativa de tempo depois da primeira tomada)$/;
  let pending = 0;
  const hideEmptyEstimate = () => {
    pending = 0;
    for (const stat of document.querySelectorAll('.stat')) {
      const hide = NO_ESTIMATE.test(stat.textContent.trim());
      if (hide !== (stat.style.display === 'none')) stat.style.display = hide ? 'none' : '';
    }
  };
  new MutationObserver(() => { pending ||= requestAnimationFrame(hideEmptyEstimate); })
    .observe(document.body, { childList: true, subtree: true, characterData: true });
  hideEmptyEstimate();

  const create = api.create;
  api.create = async (title, kind, brief = {}) => {
    const projectId = chosen;
    chosen = '';
    let mine = {};  // the user's last choices (previews on or off), before the project's own defaults
    try { mine = (await prefs()).previews ? { previews: true, plan_first: true } : {}; } catch (error) { console.warn('[showrunner-projects]', error); }
    if (!projectId) return create(title, kind, { ...mine, ...brief });
    let defaults = {};
    try { const { kind: _kind, ...rest } = (await json(`api/projects/${projectId}`)).brief || {}; defaults = rest; } catch (error) { console.warn('[showrunner-projects]', error); }
    if (defaults.previews) defaults.plan_first = true;
    const doc = await create(title, kind, { ...mine, ...defaults, ...(mine.previews ? mine : {}), ...brief });
    try {
      await json('api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ production_id: doc.id, project_id: projectId }) });
    } catch (error) {
      alert(t('The production was created, but the project could not be applied:') + ' ' + error.message);
    }
    return doc;
  };
}
