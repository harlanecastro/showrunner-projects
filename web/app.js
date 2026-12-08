// Showrunner Projects: the page that lists, edits, imports and exports projects, and applies one to an existing production.
import { t } from './i18n.js';

const SR = new URL('../showrunner/api/', location.href);
const KIND_NAMES = { music_video: 'Music video', short_film: 'Short film', ad: 'Ad', trailer: 'Trailer', story: 'Illustrated story', remake: 'Viggle Remake', free: 'Anything' };
const RESOLUTIONS = ['480p', '720p', '1080p'];
const TEXT_DESIGNS = ['classic', 'bold', 'elegant', 'minimal', 'typewriter', 'storybook'];
const IMAGE = /\.(png|jpe?g|webp|gif|bmp)$/i, AUDIO = /\.(wav|mp3|flac|ogg|m4a|aac)$/i;

const state = { projects: [], doc: null, dirty: false, kinds: Object.keys(KIND_NAMES), aspects: ['16:9', '9:16', '1:1', '4:3', '2.39:1'], roles: [], productions: [] };
const side = document.getElementById('side'), main = document.getElementById('main');

async function call(method, path, body, base = '') {
  const options = { method, headers: {} };
  if (body instanceof FormData) options.body = body;
  else if (body !== undefined) { options.body = JSON.stringify(body); options.headers['Content-Type'] = 'application/json'; }
  const response = await fetch(new URL(path, base || location.href), options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `${response.status} ${response.statusText}`);
  return data;
}
const api = (method, path, body) => call(method, `api/${path}`, body);

function toast(text) {
  const box = document.getElementById('toast');
  box.textContent = text; box.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { box.hidden = true; }, 2600);
}
function guard(fn) { return async (...args) => { try { await fn(...args); } catch (error) { console.error(error); toast(error.message); } }; }
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child.nodeType ? child : String(child));
  return node;
}
// Dialogs in the Showrunner's own shape: a title, a line of text, a field or not, Cancel and the action.
function dialog({ title, text = '', field = false, value = '', placeholder = '', ok = t('Save'), danger = false }) {
  return new Promise(resolve => {
    const input = field ? el('input', { class: 'input', value, placeholder }) : null;
    const back = el('div', { class: 'modal-back' },
      el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
        el('h3', {}, title), text ? el('p', {}, text) : null, input,
        el('div', { class: 'actions' }, el('button', { class: 'btn ghost', 'data-r': '0' }, t('Cancel')), el('button', { class: `btn ${danger ? 'danger-fill' : 'primary'}`, 'data-r': '1' }, ok))));
    const close = result => { back.remove(); document.removeEventListener('keydown', keys, true); resolve(result); };
    const accept = () => close(field ? input.value : true);
    const keys = event => {
      if (event.key === 'Escape') { event.preventDefault(); close(field ? null : false); }
      if (event.key === 'Enter' && (!field || event.target === input)) { event.preventDefault(); accept(); }
    };
    back.addEventListener('click', event => {
      if (event.target === back) return close(field ? null : false);
      const button = event.target.closest('[data-r]');
      if (button) button.dataset.r === '1' ? accept() : close(field ? null : false);
    });
    document.addEventListener('keydown', keys, true);
    document.body.append(back);
    (input || back.querySelector('[data-r="1"]')).focus();
    input?.select();
  });
}
const ask = options => dialog({ ...options, field: true });
const confirmDialog = options => dialog(options);

const fileUrl = path => `api/projects/${state.doc.id}/file?path=${encodeURIComponent(path)}`;
function touch() { state.dirty = true; document.querySelector('.dirty')?.removeAttribute('hidden'); }

// Fields bound to a path of the document
function get(obj, path) { return path.split('.').reduce((value, key) => value?.[key], obj); }
function set(obj, path, value) {
  const keys = path.split('.'), last = keys.pop();
  const target = keys.reduce((value, key) => (value[key] ??= {}), obj);
  if (value === '' || value === null || value === undefined) delete target[last]; else target[last] = value;
  touch();
}
function text(label, obj, path, { area = false, rows = 4, placeholder = '', hint = '' } = {}) {
  const input = area ? el('textarea', { rows, placeholder }) : el('input', { placeholder });
  input.value = get(obj, path) ?? '';
  input.addEventListener('input', () => set(obj, path, input.value));
  return el('label', { class: 'field' }, el('span', {}, label), input, hint ? el('div', { class: 'hint' }, hint) : null);
}
function number(label, obj, path, step = 'any') {
  const input = el('input', { type: 'number', step });
  input.value = get(obj, path) ?? '';
  input.addEventListener('input', () => set(obj, path, input.value === '' ? null : Number(input.value)));
  return el('label', { class: 'field' }, el('span', {}, label), input);
}
function choice(label, obj, path, options) {
  const select = el('select');
  select.add(new Option('—', ''));
  for (const [value, name] of options) select.add(new Option(name, value));
  const current = get(obj, path);
  select.value = current === undefined || current === null ? '' : String(current);
  select.addEventListener('change', () => set(obj, path, select.value === '' ? null : (typeof options[0]?.[0] === 'number' ? Number(select.value) : select.value)));
  return el('label', { class: 'field' }, el('span', {}, label), select);
}
function check(label, obj, path) {
  const input = el('input', { type: 'checkbox' });
  input.checked = !!get(obj, path);
  input.addEventListener('change', () => set(obj, path, input.checked));
  return el('label', { class: 'check' }, input, label);
}
function tags(label, obj, path) {
  const input = el('input');
  input.value = (get(obj, path) || []).join(', ');
  input.addEventListener('input', () => set(obj, path, input.value.split(',').map(item => item.trim()).filter(Boolean)));
  return el('label', { class: 'field' }, el('span', {}, label), input);
}
function lines(label, obj, path) {
  const input = el('textarea', { rows: 3 });
  input.value = (get(obj, path) || []).join('\n');
  input.addEventListener('input', () => set(obj, path, input.value.split('\n').map(item => item.trim()).filter(Boolean)));
  return el('label', { class: 'field' }, el('span', {}, label), input);
}

async function upload(files) {
  const paths = [];
  for (const file of files) {
    toast(t('Uploading…'));
    const form = new FormData();
    form.append('file', file, file.name);
    paths.push((await api('POST', `projects/${state.doc.id}/media`, form)).path);
  }
  return paths;
}
function picker(accept, multiple, then) {
  const input = el('input', { type: 'file', accept, multiple });
  input.addEventListener('change', guard(async () => { if (input.files.length) await then(await upload([...input.files])); }));
  input.click();
}

// Sidebar
function drawSide() {
  side.replaceChildren(
    el('h1', {}, t('Projects')),
    el('p', { class: 'hint' }, t('Reusable settings for Showrunner productions: a series bible, a brand\'s design system.')),
    el('div', { class: 'bar' },
      el('button', { class: 'primary', onclick: guard(async () => {
        const name = await ask({ title: t('New project'), text: t('Its name (you can change it later, at the top of the page).'), placeholder: t('New project'), ok: t('Create') });
        if (name === null) return;
        if (state.dirty && !await discard()) return;
        const doc = await api('POST', 'projects', { name: name.trim() || t('New project') });
        state.dirty = false;
        await loadList(); await open(doc.id);
      }) }, t('New project')),
      el('button', { onclick: () => {
        const input = el('input', { type: 'file', accept: '.zip' });
        input.addEventListener('change', guard(async () => {
          const form = new FormData(); form.append('file', input.files[0]);
          const doc = await api('POST', 'projects/import', form);
          await loadList(); await open(doc.id);
        }));
        input.click();
      } }, t('Import'))),
    el('div', { class: 'list' }, state.projects.map(project => el('button', { class: state.doc?.id === project.id ? 'on' : '', onclick: guard(() => open(project.id)) },
      project.name, el('small', {}, [t(KIND_NAMES[project.kind] || ''), `${project.cast} · ${project.places}`].filter(Boolean).join(' · '))))),
  );
}

// Cast and places
function memberCard(list, index, isPlace) {
  const member = list[index];
  const thumbs = el('div', { class: 'thumbs' }, member.images.map(path => el('div', { class: `thumb ${member.master === path ? 'master' : ''}`, title: path, onclick: () => { member.master = path; touch(); draw(); } },
    IMAGE.test(path) ? el('img', { src: fileUrl(path), loading: 'lazy' }) : path.split('/').pop(),
    el('button', { class: 'small', onclick: event => { event.stopPropagation(); member.images = member.images.filter(item => item !== path); if (member.master === path) member.master = member.images[0] || ''; touch(); draw(); } }, '×'))));
  return el('div', { class: 'card' },
    el('header', {}, (() => { const input = el('input', { value: member.name, placeholder: t('Name') }); input.addEventListener('input', () => { member.name = input.value; touch(); }); return input; })(),
      el('button', { class: 'small danger', onclick: () => { list.splice(index, 1); touch(); draw(); } }, t('Remove'))),
    isPlace ? null : text(t('Role'), member, 'role'),
    text(t('Description (kept word for word)'), member, 'description', { area: true, rows: 4 }),
    el('div', { class: 'hint' }, t('Pictures') + ' — ' + t('Click a picture to make it the reference.')),
    thumbs,
    el('button', { class: 'small', onclick: () => picker('image/*', true, paths => { member.images.push(...paths); member.master ||= paths[0]; touch(); draw(); }) }, t('Add pictures')),
    isPlace ? null : [
      el('h3', { class: 'hint' }, t('Voice sample')),
      member.voice ? [el('audio', { controls: true, src: fileUrl(member.voice) }), el('button', { class: 'small', onclick: () => { member.voice = ''; touch(); draw(); } }, t('Remove'))] :
        el('button', { class: 'small', onclick: () => picker('audio/*', false, paths => { member.voice = paths[0]; touch(); draw(); }) }, t('Add a voice')),
      text(t('Voice description'), member, 'voice_description'),
      text(t('Transcript of the voice sample'), member, 'voice_text'),
    ],
    check(t('Locked'), member, 'locked'),
  );
}

function drawRoles(brief) {
  if (!state.roles.length) return null;
  brief.templates ||= {};
  return el('div', { class: 'grid' }, state.roles.map(role => {
    const select = el('select');
    select.add(new Option(`${t('Auto')}${role.auto ? ` (${role.auto.split('/').pop()})` : ''}`, ''));
    for (const option of role.choices) select.add(new Option(option.label, option.value));
    select.value = brief.templates[role.id] || '';
    select.addEventListener('change', () => { if (select.value) brief.templates[role.id] = select.value; else delete brief.templates[role.id]; touch(); });
    return el('label', { class: 'field' }, el('span', {}, role.label), select);
  }));
}

function draw() {
  drawSide();
  const doc = state.doc;
  if (!doc) { main.replaceChildren(el('p', { class: 'empty' }, state.projects.length ? t('Pick a project on the left.') : t('No project yet. Create one to start.'))); return; }
  const brief = doc.brief, style = doc.style, music = doc.music;
  const productionSelect = el('select');
  productionSelect.add(new Option(t('Pick a production'), ''));
  for (const production of state.productions.filter(item => !item.archived)) productionSelect.add(new Option(`${production.title}${production.project_id ? ` [${production.project_id}]` : ''}`, production.id));
  main.replaceChildren(
    el('div', { class: 'bar' },
      el('h1', { class: 'grow' }, doc.name),
      el('span', { class: 'dirty', hidden: !state.dirty }, t('Unsaved changes')),
      el('button', { class: 'primary', onclick: guard(save) }, t('Save')),
      el('button', { onclick: guard(async () => { const copy = await api('POST', `projects/${doc.id}/duplicate`); await loadList(); await open(copy.id); }) }, t('Duplicate')),
      el('a', { class: 'btn', href: `api/projects/${doc.id}/export`, download: '' }, t('Export')),
      el('button', { class: 'danger', onclick: guard(async () => { if (!await confirmDialog({ title: t('Delete project?'), text: `"${doc.name}": ` + t('it goes to the trash folder of the projects, and the productions made from it keep what they already have.'), ok: t('Delete project'), danger: true })) return; state.dirty = false; await api('DELETE', `projects/${doc.id}`); state.doc = null; await loadList(); draw(); }) }, t('Delete'))),

    el('h2', {}, t('General')),
    text(t('Name'), doc, 'name'),
    text(t('Description'), doc, 'description', { area: true, rows: 2 }),

    el('h2', {}, t('Rules')),
    text(t('Project rules'), doc, 'rules', { area: true, rows: 10, hint: t('Sent to the showrunner in every task of a production of this project: editorial line, look, what to avoid.') }),
    text(t('Prompt rules'), doc, 'prompt_rules', { area: true, rows: 10, hint: t('Followed in every prompt the showrunner writes (shots, pictures, cards) for this project.') }),

    el('h2', {}, t('Brief defaults')),
    el('div', { class: 'grid' },
      choice(t('Format'), brief, 'kind', state.kinds.map(kind => [kind, t(KIND_NAMES[kind] || kind)])),
      choice(t('Aspect'), brief, 'aspect', state.aspects.map(aspect => [aspect, aspect])),
      choice(t('Target resolution'), brief, 'resolution', RESOLUTIONS.map(value => [value, value])),
      choice(t('Draft resolution'), brief, 'draft_resolution', RESOLUTIONS.map(value => [value, value])),
      text(t('Language'), brief, 'language', { placeholder: 'en, pt, es…' }),
      choice(t('Pacing'), brief, 'pacing', [[-1, t('Calm')], [0, t('Normal')], [1, t('Fast')]]),
      number(t('Duration (s)'), brief, 'duration_s'),
      number(t('Shortest shot (s)'), brief, 'shot_min_s'),
      number(t('Longest shot (s)'), brief, 'shot_max_s')),
    tags(t('Style tags (comma separated)'), brief, 'style_tags'),
    text(t('Style (free text)'), brief, 'style', { area: true, rows: 2 }),
    text(t('Concept template'), brief, 'text', { area: true, rows: 3 }),
    check(t('Review the plan before shooting'), brief, 'plan_first'),
    check(t('Review the takes before the edit'), brief, 'review_before_edit'),
    check(t('Make previews after planning'), brief, 'previews'),
    check(t('Let the showrunner look at other productions'), brief, 'read_other_productions'),
    check(t('The video model says the lines'), brief, 'voices_from_model'),
    el('h3', { class: 'hint' }, t('Models')),
    drawRoles(brief),

    el('h2', {}, t('Style')),
    el('div', { class: 'grid' }, text(t('Palette'), style, 'palette'), choice(t('Text design'), style, 'text_design', TEXT_DESIGNS.map(value => [value, value]))),
    text(t('Look'), style, 'look', { area: true, rows: 3 }),
    text(t('Camera'), style, 'camera', { area: true, rows: 2 }),
    text(t('Lighting'), style, 'lighting', { area: true, rows: 2 }),
    text(t('Notes (continuity sheet)'), style, 'notes', { area: true, rows: 4 }),
    lines(t('Props (one per line)'), style, 'props'),

    el('h2', {}, t('Cast')),
    el('div', { class: 'cards' }, doc.cast.map((_, index) => memberCard(doc.cast, index, false))),
    el('p', {}, el('button', { onclick: () => { doc.cast.push({ name: '', role: '', description: '', images: [], master: '', voice: '', voice_description: '', voice_text: '', locked: true, looks: [] }); touch(); draw(); } }, t('Add a member'))),

    el('h2', {}, t('Places')),
    el('div', { class: 'cards' }, doc.places.map((_, index) => memberCard(doc.places, index, true))),
    el('p', {}, el('button', { onclick: () => { doc.places.push({ name: '', role: 'place', description: '', images: [], master: '', voice: '', voice_description: '', voice_text: '', locked: true, looks: [] }); touch(); draw(); } }, t('Add a place'))),

    el('h2', {}, t('Music recipe')),
    text(t('Music style (prompt)'), music, 'style_prompt', { area: true, rows: 5 }),
    text(t('Never in the music'), music, 'exclude', { area: true, rows: 2 }),
    el('div', { class: 'grid' }, number('BPM', music, 'bpm', 1), text(t('Key'), music, 'key'), number(t('Song length (s)'), music, 'duration_s'), text(t('Language'), music, 'language')),
    text(t('Lyrics rules'), music, 'lyrics_rules', { area: true, rows: 3 }),

    el('h2', {}, t('Brand files')),
    el('p', { class: 'hint' }, t('Added to the media bin of every production made from the project.')),
    el('div', { class: 'files' }, doc.assets.map((asset, index) => el('div', { class: 'file' },
      IMAGE.test(asset.path) ? el('img', { src: fileUrl(asset.path) }) : AUDIO.test(asset.path) ? el('span', {}, '♪') : el('span', {}, '▣'),
      (() => { const input = el('input', { value: asset.name, placeholder: t('Name') }); input.addEventListener('input', () => { asset.name = input.value; touch(); }); return input; })(),
      (() => { const input = el('input', { value: asset.note, placeholder: t('How to use it') }); input.addEventListener('input', () => { asset.note = input.value; touch(); }); return input; })(),
      el('button', { class: 'small danger', onclick: () => { doc.assets.splice(index, 1); touch(); draw(); } }, t('Remove'))))),
    el('p', {}, el('button', { onclick: () => picker('', true, paths => { doc.assets.push(...paths.map(path => ({ path, name: path.split('/').pop(), note: '' }))); touch(); draw(); }) }, t('Add files'))),

    el('h2', {}, t('Apply to a production')),
    el('div', { class: 'bar' }, productionSelect, el('button', { onclick: guard(async () => {
      if (!productionSelect.value) return;
      if (state.dirty) { toast(t('Save the project first.')); return; }
      await api('POST', 'apply', { production_id: productionSelect.value, project_id: doc.id });
      toast(t('Applied.')); await loadProductions(); draw();
    }) }, t('Apply'))),
  );
}

async function save() {
  state.doc = await api('PUT', `projects/${state.doc.id}`, state.doc);
  state.dirty = false;
  await loadList();
  draw();
  toast(t('Saved.'));
}
function discard() {
  return confirmDialog({ title: t('Discard unsaved changes?'), text: t('The changes to this project since you last saved it will be lost.'), ok: t('Discard'), danger: true });
}
async function open(id) {
  if (state.dirty && id !== state.doc?.id && !await discard()) return;
  state.doc = await api('GET', `projects/${id}`);
  state.dirty = false;
  draw();
}
async function loadList() { state.projects = (await api('GET', 'projects')).projects; }
async function loadProductions() { try { state.productions = (await api('GET', 'productions')).productions; } catch { state.productions = []; } }

guard(async () => {
  await Promise.all([loadList(), loadProductions(),
    call('GET', 'state', undefined, SR).then(data => { state.kinds = data.kinds || state.kinds; state.aspects = data.aspects || state.aspects; }).catch(() => {}),
    call('GET', 'templates', undefined, SR).then(data => { state.roles = data.roles || []; }).catch(() => {})]);
  draw();
  if (state.projects.length === 1) await open(state.projects[0].id);
})();
window.addEventListener('beforeunload', event => { if (state.dirty) event.preventDefault(); });
