// Shot previews inside the Showrunner page: the Brief option, the Storyboard button, the pictures on the cards and in the shot panel,
// and the dialog that asks for them. A first preview is made straight from the plan; a new one always comes with a note, for the showrunner.
import { t } from './i18n.js';
import { setPrefs } from './prefs.js';

const BASE = new URL('../showrunner-projects/', location.href);
// The Showrunner's markup this relies on, in one place: when it changes, a part does not appear and nothing else changes.
const SEL = {
  app: 'app', overlay: 'overlay-root',
  briefToggle: '#plan-first', briefSibling: '#review-edit',
  tools: '#sb-tools', shoot: '#shoot', tier: '[data-tier-toggle]', toolsRow: ':scope > .row:last-of-type',
  card: '#board article.shot[data-id]', cardMedia: '.shot-media', cardArt: '.ph-art, .ph', cardTag: '.shot-status .tag',
  fixDialog: '.modal.fix-dialog', menu: '.menu[role="menu"]', cardAny: '#board article.shot', panelMore: '#i-more',
  inspector: '#side-inspector .inspector', lock: '#i-lock', player: '#i-player', playerArt: '.ph-art, .empty', verdict: '.verdict-row', bulk: '[data-bulk]',
};
const MARK = 'data-sr-preview';
// The Showrunner's own check icon (ui.js icon('check')), so the preview's ✓ looks like the take's
const CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';

async function json(path, options) {
  const response = await fetch(new URL(path, BASE), options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `${response.status} ${response.statusText}`);
  return data;
}

export function install({ state, actions, shotPoster, toast }) {
  if (window.__srPreviews) return;
  window.__srPreviews = true;
  let busy = { queued: [], current: null, agent: [], errors: [] }, seenErrors = 0, dialogRefresh = null, ui = null;
  // The Showrunner's own menu and confirm dialog (the same module its pages use)
  import(new URL('../../showrunner/assets/js/ui.js', import.meta.url).href).then(module => { ui = module; }).catch(error => console.warn('[showrunner-projects] ui', error));
  const say = (text, kind = 'info') => (toast ? toast(text, kind) : console.log(text));
  const doc = () => state.doc;
  const shotOf = id => doc()?.shots?.find(shot => shot.id === id);
  const previewOf = shot => shot?.preview?.path ? actions.file(shot.preview.path) : '';
  const making = id => busy.current === id || busy.queued.includes(id) || busy.agent.includes(id);
  // Approving a preview is the user's mark, never a condition: Shoot, Assemble and Deliver work the same with or without it.
  const approved = shot => !!shot?.preview?.approved;
  async function approve(ids, ok) {
    try {
      await json(`api/previews/${encodeURIComponent(doc().id)}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shots: ids, ok }) });
    } catch (error) { say(error.message, 'error'); }
  }
  // Shots with an approved preview and no take yet: what "Shoot approved" shoots (the Board's Shoot still shoots them all)
  const approvedToShoot = () => (doc()?.shots || []).filter(shot => shot.included !== false && !shot.locked && !shot.takes?.length && approved(shot));
  const notApprovedToShoot = () => (doc()?.shots || []).filter(shot => shot.included !== false && !shot.locked && !shot.takes?.length && !approved(shot));
  // A button made once and relabelled when the state changes (the Showrunner redraws its parts on its own)
  function label(button, text, title, on) {
    if (button.textContent !== text) button.textContent = text;
    if (title !== undefined && button.title !== title) button.title = title;
    if (on !== undefined) button.classList.toggle('active', on);
  }
  const el = (html) => { const box = document.createElement('div'); box.innerHTML = html.trim(); return box.firstElementChild; };
  const esc = text => String(text ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Brief: the option, beside "Review the plan before shooting"
  function briefToggle() {
    const anchor = document.querySelector(SEL.briefToggle);
    if (!anchor || !doc()) return;
    const on = !!doc().brief.previews;
    let row = document.querySelector(`[${MARK}-toggle]`);
    if (!row) {
      row = el(`<label class="row wangp-ptbr-skip" ${MARK}-toggle style="gap:12px;cursor:pointer"><span class="toggle"></span><span><b>${esc(t('Make previews'))}</b><br><span class="muted">${esc(t('Once the plan is ready, one picture of each shot for you to review before shooting. It also turns on the plan review.'))}</span></span></label>`);
      row.addEventListener('click', event => {
        event.preventDefault();
        const next = !doc().brief.previews;
        actions.ops([{ op: 'brief', fields: { previews: next, ...(next ? { plan_first: true } : {}) } }]);
        setPrefs({ previews: next });  // the next productions start with the user's choice
      });
      const sibling = document.querySelector(SEL.briefSibling)?.closest('label') || anchor.closest('label');
      sibling.after(row);
    }
    row.querySelector('.toggle').classList.toggle('on', on);
  }

  // Storyboard toolbar: "Stop previews", while some are being made
  function stopButton() {
    const tools = document.querySelector(SEL.tools), working = busy.queued.length || busy.current || busy.agent.length;
    let button = tools?.querySelector(`[${MARK}-stop]`);
    if (!tools || !working) { button?.remove(); return; }
    const left = busy.queued.length + (busy.current ? 1 : 0) + busy.agent.length;
    const label = `${t('Stop previews')} (${left})`;
    if (!button) {
      button = el(`<button class="btn small danger wangp-ptbr-skip" ${MARK}-stop title="${esc(t('The previews already made stay'))}"></button>`);
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await json(`api/previews/${encodeURIComponent(doc().id)}/stop`, { method: 'POST' });
          say(t('Previews stopped. The ones already made stay.'), 'ok');
          poll();
        } catch (error) { say(error.message, 'error'); button.disabled = false; }
      });
      const make = tools.querySelector(`[${MARK}-button]`);
      if (make) make.after(button); else tools.querySelector(SEL.shoot)?.before(button);
    }
    if (button.textContent !== label) button.textContent = label;
  }

  // Storyboard toolbar: "Make previews"
  function toolbarButton() {
    const tools = document.querySelector(SEL.tools);
    if (!tools || tools.querySelector(`[${MARK}-button]`) || !doc()?.shots?.length) return;
    const button = el(`<button class="btn small wangp-ptbr-skip" ${MARK}-button title="${esc(t('A picture of each shot, to review before shooting'))}">${esc(t('Make previews'))}</button>`);
    button.addEventListener('click', () => {
      const picked = [...(state.selection || [])];
      const missing = doc().shots.filter(shot => shot.included !== false && !shot.preview && !shot.takes?.length).map(shot => shot.id);
      openDialog(picked.length ? picked : missing.length ? missing : doc().shots.filter(shot => shot.included !== false).map(shot => shot.id));
    });
    const shoot = tools.querySelector(SEL.shoot), tier = tools.querySelector(SEL.tier), row = tools.querySelector(SEL.toolsRow);
    if (shoot) shoot.before(button); else if (tier) tier.after(button); else (row || tools).append(button);
  }

  // Storyboard toolbar: how many previews are approved (a click selects those shots), and "Shoot approved", a shortcut beside Shoot
  function approvalTools() {
    const tools = document.querySelector(SEL.tools);
    if (!tools || !doc()) return;
    const shots = doc().shots.filter(shot => shot.included !== false && shot.preview);
    const yes = shots.filter(approved);
    let counter = tools.querySelector(`[${MARK}-approved]`);
    if (!shots.length) counter?.remove();
    else {
      if (!counter) {
        counter = el(`<button class="chip clickable wangp-ptbr-skip" ${MARK}-approved style="white-space:nowrap"></button>`);
        counter.addEventListener('click', () => {
          const ids = doc().shots.filter(approved).map(shot => shot.id);
          if (!ids.length) return say(t('No preview is approved yet.'));
          state.selection = new Set(ids);
          actions.select(ids.at(-1), { keep: true, open: false });
        });
        const anchor = tools.querySelector(`[${MARK}-button]`) || tools.querySelector(SEL.shoot);
        if (anchor) anchor.before(counter); else (tools.querySelector(SEL.toolsRow) || tools).append(counter);
      }
      label(counter, `${yes.length}/${shots.length} ${t('previews approved')}`, t('Select the shots whose preview you approved'));
      counter.style.color = yes.length ? 'var(--green)' : '';
    }
    // only when it shoots fewer shots than Shoot would: some approved, some not
    const ready = approvedToShoot(), others = notApprovedToShoot();
    let shootApproved = tools.querySelector(`[${MARK}-shoot-approved]`);
    if (!ready.length || !others.length || state.selection?.size) { shootApproved?.remove(); return; }
    if (!shootApproved) {
      shootApproved = el(`<button class="btn small wangp-ptbr-skip" ${MARK}-shoot-approved></button>`);
      shootApproved.addEventListener('click', () => {
        const ids = approvedToShoot().map(shot => shot.id);
        if (ids.length) actions.direct('shoot', '', ids);
      });
      const shoot = tools.querySelector(SEL.shoot);
      if (shoot) shoot.before(shootApproved); else (tools.querySelector(SEL.toolsRow) || tools).append(shootApproved);
    }
    const blocked = actions.directorBlocked?.() || '';
    shootApproved.disabled = !!blocked;
    label(shootApproved, `${t('Shoot approved')} (${ready.length})`,
      blocked || t('The showrunner shoots only the shots whose preview you approved. Shoot still shoots them all: approving is optional.'));
  }

  // Cards: the preview where a shot without a take shows its placeholder
  function cards() {
    for (const card of document.querySelectorAll(SEL.card)) {
      const shot = shotOf(card.dataset.id);
      if (!shot || shot.takes?.length) continue;
      const src = previewOf(shot), media = card.querySelector(SEL.cardMedia);
      if (src && media) {
        let img = media.querySelector(`img[${MARK}]`);
        if (!img || img.getAttribute('src') !== src) {
          media.querySelectorAll(SEL.cardArt).forEach(node => node.remove());
          img?.remove();
          img = el(`<img ${MARK} src="${esc(src)}" alt="" loading="lazy" draggable="false">`);
          media.prepend(img);
        }
      }
      const yes = !making(shot.id) && src && approved(shot);
      const tag = card.querySelector(SEL.cardTag), text = making(shot.id) ? t('Making preview…') : src ? (yes ? t('Preview approved') : t('Preview')) : '';
      if (tag && text && tag.textContent !== text) { tag.dataset.srOriginal ??= tag.textContent; tag.textContent = text; tag.classList.add('wangp-ptbr-skip'); }
      else if (tag && !text && tag.dataset.srOriginal !== undefined && tag.textContent !== tag.dataset.srOriginal) tag.textContent = tag.dataset.srOriginal;
      if (tag) { const color = yes ? 'var(--green)' : ''; if (tag.style.color !== color) tag.style.color = color; }
      // ✓ on the card itself, so the plan can be approved on the Board without opening every shot
      let tick = media?.querySelector(`[${MARK}-tick]`);
      if (!media || !src || making(shot.id)) tick?.remove();
      else {
        if (!tick) {
          tick = el(`<button type="button" class="wangp-ptbr-skip" ${MARK}-tick style="position:absolute;left:8px;bottom:8px;z-index:3;width:30px;height:30px;border-radius:50%;border:2px solid #fff;font:700 16px/1 system-ui;cursor:pointer;display:grid;place-items:center;padding:0;box-shadow:0 1px 4px rgba(0,0,0,.4)">✓</button>`);
          for (const type of ['pointerdown', 'mousedown', 'dblclick']) tick.addEventListener(type, event => event.stopPropagation());
          tick.addEventListener('click', event => { event.stopPropagation(); event.preventDefault(); const now = shotOf(card.dataset.id); if (now) approve([now.id], !approved(now)); });
          if (getComputedStyle(media).position === 'static') media.style.position = 'relative';
          media.append(tick);
        }
        const background = yes ? 'var(--green, #22c55e)' : 'rgba(0,0,0,.55)', title = yes ? t('Approved: click to take your approval back') : t('Approve preview');
        if (tick.style.background !== background) tick.style.background = background;
        if (tick.title !== title) tick.title = title;
      }
    }
  }

  // Shot panel: the preview in the player, and the button to (re)make it
  function inspector() {
    const root = document.querySelector(SEL.inspector);
    if (!root || !doc()) return;
    const ids = [...(state.selection || [])];
    if (ids.length === 1) {
      const shot = shotOf(ids[0]);
      if (!shot) return;
      const player = root.querySelector(SEL.player), src = previewOf(shot);
      if (player && src && !shot.takes?.length) {
        const img = player.querySelector(`img[${MARK}]`);
        if (!img || img.getAttribute('src') !== src) {
          player.querySelectorAll(SEL.playerArt).forEach(node => node.remove());
          img?.remove();
          if (getComputedStyle(player).position === 'static') player.style.position = 'relative';
          const big = el(`<img ${MARK} src="${esc(src)}" alt="" title="${esc(t('Click to see it large'))}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;cursor:zoom-in">`);
          big.addEventListener('click', event => { event.stopPropagation(); event.preventDefault(); lightbox(src, shot); }, true);
          player.prepend(big);
        }
        // what happens in the shot, the words the player showed before the picture, now under it
        const words = (shot.intent || '').trim();
        let caption = player.parentElement?.querySelector(`[${MARK}-caption]`);
        if (words && (!caption || caption.textContent !== words)) {
          caption?.remove();
          caption = el(`<p ${MARK}-caption class="muted wangp-ptbr-skip" style="margin:8px 2px 0;font-size:13px;line-height:1.45;white-space:pre-wrap"></p>`);
          caption.textContent = words;
          player.after(caption);
        }
      }
      if (src && !shot.takes?.length) versionStrip(root, player, shot);
      const row = root.querySelector(SEL.verdict);
      if (row && !row.querySelector(`[${MARK}-button]`)) {
        const button = el(`<button class="btn wangp-ptbr-skip" ${MARK}-button>${esc(shot.preview ? t('Redo preview') : t('Make preview'))}</button>`);
        button.addEventListener('click', () => openDialog([shot.id]));
        row.append(button);
      }
      // ✓ the preview, in the panel's head next to the lock, as the Showrunner's own ✓ of a take: before a take only
      // (once shot, the take's own ✓ is the one that counts)
      const lock = root.querySelector(SEL.lock);
      let check = root.querySelector(`[${MARK}-approve]`);
      if (!lock || !src || shot.takes?.length || making(shot.id)) check?.remove();
      else {
        if (!check || check.dataset.shot !== shot.id) {
          check?.remove();
          check = el(`<button class="btn small icon approve" ${MARK}-approve>${CHECK_ICON}</button>`);
          check.dataset.shot = shot.id;
          check.addEventListener('click', () => approve([shot.id], !approved(shotOf(shot.id))));
        }
        if (check.previousElementSibling !== lock) lock.after(check);
        const yes = approved(shot);
        check.classList.toggle('active', yes);
        const title = yes ? t('Preview approved: click to take your approval back') : t('Approve this preview. Optional: shooting never waits for it.');
        if (check.title !== title) check.title = title;
      }
    } else if (ids.length > 1) {
      const bulk = root.querySelector(SEL.bulk)?.parentElement;
      if (bulk && !bulk.querySelector(`[${MARK}-button]`)) {
        const button = el(`<button class="btn wangp-ptbr-skip" ${MARK}-button>${esc(t('Previews'))} (${ids.length})</button>`);
        button.addEventListener('click', () => openDialog([...(state.selection || [])]));
        bulk.append(button);
      }
      const withPreview = ids.map(shotOf).filter(shot => shot?.preview && !shot.takes?.length);
      let check = bulk?.querySelector(`[${MARK}-approve]`);
      if (!bulk || !withPreview.length) check?.remove();
      else {
        if (!check) {
          check = el(`<button class="btn wangp-ptbr-skip" ${MARK}-approve></button>`);
          check.addEventListener('click', () => {
            const list = [...(state.selection || [])].map(shotOf).filter(shot => shot?.preview && !shot.takes?.length);
            approve(list.map(shot => shot.id), !list.every(approved));
          });
          bulk.append(check);
        }
        const all = withPreview.every(approved);
        label(check, all ? `${t('Take approval back')} (${withPreview.length})` : `✓ ${t('Approve previews')} (${withPreview.length})`);
      }
    }
  }

  // The shot's previews, as the Showrunner shows a shot's takes: click one to use it, right-click to see it large or remove it
  const versionCache = new Map();  // `${production}:${shot}:${preview path}` -> versions, while they are fetched or known
  async function loadVersions(key, shot) {
    if (versionCache.has(key)) return;
    versionCache.set(key, null);
    try {
      versionCache.set(key, (await json(`api/previews/${encodeURIComponent(doc().id)}/${encodeURIComponent(shot.id)}/versions`)).versions);
    } catch (error) { versionCache.delete(key); console.warn('[showrunner-projects] versions', error); return; }
    schedule();
  }
  function versionStrip(root, player, shot) {
    const key = `${doc().id}:${shot.id}:${shot.preview.path}`, list = versionCache.get(key);
    let strip = root.querySelector(`[${MARK}-versions]`);
    if (list === undefined) { loadVersions(key, shot); return; }
    if (!list || list.length < 2) { strip?.remove(); return; }
    if (strip?.dataset.key === key) return;
    strip?.remove();
    strip = el(`<div ${MARK}-versions class="wangp-ptbr-skip" style="margin-top:10px"><div class="label"></div><div class="takes"></div></div>`);
    strip.dataset.key = key;
    strip.querySelector('.label').innerHTML = `${esc(t('Previews'))} <span class="muted" style="text-transform:none;letter-spacing:0;font-weight:500">${esc(t('click to use · right-click to see it large or remove'))}</span>`;
    strip.querySelector('.takes').innerHTML = list.map(version => `<div class="take ${version.path === shot.preview.path ? 'on' : ''}" data-preview-version="${esc(version.path)}" title="${esc(version.note || '')}">
      <img src="${esc(actions.file(version.path))}" alt="" loading="lazy" decoding="async"><span class="take-label">P${version.number}</span></div>`).join('');
    const use = path => json(`api/previews/${encodeURIComponent(doc().id)}/${encodeURIComponent(shot.id)}/use`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) }).catch(error => say(error.message, 'error'));
    const remove = async path => {
      const ok = ui?.confirmDialog ? await ui.confirmDialog({ title: t('Remove this preview?'), text: t('It goes to the previews trash folder of the production.'), ok: t('Remove'), danger: true }) : confirm(t('Remove this preview?'));
      if (!ok) return;
      try { await json(`api/previews/${encodeURIComponent(doc().id)}/${encodeURIComponent(shot.id)}/remove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) }); versionCache.clear(); schedule(); }
      catch (error) { say(error.message, 'error'); }
    };
    strip.querySelectorAll('[data-preview-version]').forEach(item => {
      const path = item.dataset.previewVersion;
      item.onclick = () => { if (path !== shot.preview.path) use(path); };
      item.oncontextmenu = event => {
        event.preventDefault();
        const items = [
          { label: t('Use this preview'), icon: 'check', action: () => use(path) },
          { label: t('See it large'), icon: 'eye', action: () => lightbox(actions.file(path), shot, true) },
          '-',
          { label: t('Remove preview'), icon: 'trash', danger: true, action: () => remove(path) },
        ];
        if (ui?.menu) ui.menu({ x: event.clientX, y: event.clientY }, items); else lightbox(actions.file(path), shot, true);
      };
    });
    (root.querySelector(`[${MARK}-caption]`) || player).after(strip);
  }

  // The Showrunner's "What should change?" dialog: the shots' previews as their thumbnails (it shows takes only)
  function fixDialog() {
    for (const dialog of document.querySelectorAll(SEL.fixDialog)) {
      for (const card of dialog.querySelectorAll('.fix-shot[data-shot]')) {
        const shot = shotOf(card.dataset.shot), src = previewOf(shot);
        if (!src || card.querySelector('img')) continue;
        card.querySelector('.fix-empty')?.remove();
        card.prepend(el(`<img ${MARK} src="${esc(src)}" alt="" loading="lazy" decoding="async">`));
      }
    }
  }

  // The shot menu (right click on a card, or ⋯ in the shot panel): "Fix preview" opens the previews dialog for the shots it is about
  const overlay = document.getElementById(SEL.overlay) || document.body;
  let shotMenuAt = 0;
  document.addEventListener('contextmenu', event => { if (event.target.closest?.(SEL.cardAny)) shotMenuAt = Date.now(); }, true);
  document.addEventListener('click', event => { if (event.target.closest?.(SEL.panelMore)) shotMenuAt = Date.now(); }, true);
  function shotMenu(menu) {
    if (menu.querySelector(`[${MARK}-menu]`) || Date.now() - shotMenuAt > 1500) return;
    const ids = [...(state.selection || [])].filter(id => shotOf(id));
    if (!ids.length) return;
    const has = ids.some(id => shotOf(id).preview);
    const label = has ? (ids.length > 1 ? `${t('Fix previews')} (${ids.length})` : t('Fix preview')) : (ids.length > 1 ? `${t('Make previews')} (${ids.length})` : t('Make preview'));
    const item = el(`<button class="wangp-ptbr-skip" ${MARK}-menu><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/></svg><span></span></button>`);
    item.querySelector('span').textContent = label;
    item.addEventListener('click', event => { event.stopPropagation(); menu.remove(); openDialog(ids); });
    const first = menu.querySelector('hr');  // after the take's own verdicts, when the shot has a take; else at the top
    if (first && menu.firstElementChild?.matches('button') && shotOf(ids[0]).takes?.length) first.after(item, document.createElement('hr'));
    else menu.prepend(item, document.createElement('hr'));
  }
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1 && node.matches?.(SEL.menu)) shotMenu(node);
  }).observe(document.body, { childList: true });

  // A preview at full size, to judge it: the arrows (or ← →) go through the shots that have one; a click outside or Esc closes it
  function lightbox(src, shot, fixed = false) {  // fixed: this picture only (an earlier version of a shot's preview), no arrows
    const shots = () => fixed ? [] : doc().shots.filter(item => item.included !== false && previewOf(item));
    let current = shot.id;
    const arrow = (side, label) => `<button ${MARK}-${side} aria-label="${esc(label)}" title="${esc(label)}" style="position:absolute;top:50%;${side === 'prev' ? 'left' : 'right'}:18px;transform:translateY(-50%);width:48px;height:48px;border-radius:50%;border:1px solid rgba(255,255,255,.18);background:rgba(17,20,27,.78);color:#fff;padding:0;cursor:pointer;display:grid;place-items:center"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="display:block;pointer-events:none"><path d="${side === 'prev' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'}"/></svg></button>`;
    const back = el(`<div class="modal-back wangp-ptbr-skip" ${MARK}-lightbox style="cursor:zoom-out;padding:24px 84px">
      <figure style="margin:0;display:flex;flex-direction:column;align-items:center;gap:10px;max-width:calc(100vw - 168px);max-height:94vh;cursor:default">
        <img alt="" style="max-width:calc(100vw - 168px);max-height:calc(94vh - 60px);object-fit:contain;border-radius:12px;box-shadow:0 24px 60px rgba(0,0,0,.5);background:#000">
        <figcaption style="color:#eceef3;font-size:13px;text-align:center;max-width:900px"><b></b> <span style="opacity:.75"></span> <span ${MARK}-count style="opacity:.5;margin-left:6px"></span></figcaption>
      </figure>${arrow('prev', t('Previous preview'))}${arrow('next', t('Next preview'))}</div>`);
    const show = id => {
      const list = shots(), item = list.find(entry => entry.id === id) || shot, position = list.findIndex(entry => entry.id === item.id);
      current = item.id;
      back.querySelector('img').src = fixed ? src : previewOf(item) || src;
      back.querySelector('b').textContent = `${doc().shots.findIndex(entry => entry.id === item.id) + 1}. ${item.title || item.id}`;
      back.querySelector('figcaption span').textContent = item.intent || '';
      back.querySelector(`[${MARK}-count]`).textContent = list.length > 1 ? `${position + 1} / ${list.length}` : '';
      back.querySelector(`[${MARK}-prev]`).style.visibility = position > 0 ? 'visible' : 'hidden';
      back.querySelector(`[${MARK}-next]`).style.visibility = position >= 0 && position < list.length - 1 ? 'visible' : 'hidden';
    };
    const step = delta => { const list = shots(), position = list.findIndex(entry => entry.id === current); if (list[position + delta]) show(list[position + delta].id); };
    const close = () => { back.remove(); document.removeEventListener('keydown', keys, true); };
    const keys = event => {
      if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); close(); }
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.stopPropagation(); event.preventDefault(); step(event.key === 'ArrowLeft' ? -1 : 1); }
    };
    back.addEventListener('click', event => {
      if (event.target.closest(`[${MARK}-prev]`)) return step(-1);
      if (event.target.closest(`[${MARK}-next]`)) return step(1);
      if (!event.target.closest('figure')) close();
    });
    show(shot.id);
    document.addEventListener('keydown', keys, true);
    (document.getElementById(SEL.overlay) || document.body).append(back);
  }

  // The dialog: which shots, and what should change
  function openDialog(ids) {
    const all = doc().shots.filter(shot => shot.included !== false);
    const picked = new Set(ids.filter(id => all.some(shot => shot.id === id)));
    const back = el(`<div class="modal-back wangp-ptbr-skip"><div class="modal fix-dialog" role="dialog" aria-modal="true"><h3>${esc(t('Shot previews'))}</h3>
      <div class="row" style="gap:8px"><button class="btn small ghost" data-all>${esc(t('All shots'))}</button><button class="btn small ghost" data-none>${esc(t('None'))}</button></div>
      <div class="fix-shots"></div>
      <textarea class="textarea" rows="3" placeholder="${esc(t('What should change? Tato on the left, closer framing, the umbrella yellow…'))}"></textarea>
      <p class="fix-hint"></p>
      <div class="actions"><button class="btn ghost" data-cancel>${esc(t('Cancel'))}</button><button class="btn primary" data-send></button></div></div></div>`);
    const strip = back.querySelector('.fix-shots'), note = back.querySelector('textarea'), send = back.querySelector('[data-send]'), hint = back.querySelector('.fix-hint');
    const refresh = () => {
      const scroll = strip.scrollLeft;
      for (const shot of all) if (making(shot.id)) picked.delete(shot.id);  // a preview being made now cannot be asked for again
      strip.innerHTML = all.map((shot, index) => {
        const thumb = previewOf(shot) || shotPoster?.(shot) || '', busyNow = making(shot.id);
        return `<button class="fix-shot ${picked.has(shot.id) ? 'on' : ''}" data-shot="${esc(shot.id)}" ${busyNow ? `disabled title="${esc(t('Making preview…'))}" style="opacity:.45;cursor:not-allowed"` : ''}>${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" decoding="async">` : '<div class="fix-empty"></div>'}<span>${index + 1}. ${esc(busyNow ? t('Making preview…') : shot.title || shot.id)}</span></button>`;
      }).join('');
      strip.scrollLeft = scroll;
      const chosen = all.filter(shot => picked.has(shot.id)), redo = chosen.filter(shot => shot.preview).length, text = note.value.trim();
      send.disabled = !chosen.length || (redo > 0 && !text);
      send.textContent = text ? t('Ask the showrunner') : `${t('Make previews')} (${chosen.length})`;
      hint.textContent = !chosen.length ? t('Click the shots whose previews you want.')
        : redo && !text ? t('Some of these shots already have a preview: say what should change, so the showrunner knows what to do.')
        : text ? t('The showrunner changes these shots as your note says and makes their new previews. Nothing is shot.')
        : t('The previews are made straight from the plan, one shot after another, with the cast and place pictures. Nothing is shot.');
    };
    const close = () => { back.remove(); if (dialogRefresh === refresh) dialogRefresh = null; };
    dialogRefresh = refresh;  // redrawn when what is being made changes
    const submit = async () => {
      if (send.disabled) return;
      const shots = all.filter(shot => picked.has(shot.id) && !making(shot.id)).map(shot => shot.id);
      send.disabled = true;
      try {
        const result = await json('api/previews', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ production: doc().id, shots, note: note.value.trim() }) });
        close();
        say(result.mode === 'agent' ? (result.queued ? t('The showrunner will do it after its current task.') : t('The showrunner is on it.')) : `${t('Making previews')}: ${shots.length}`, 'ok');
        poll();
      } catch (error) { say(error.message, 'error'); send.disabled = false; }
    };
    back.addEventListener('click', event => {
      if (event.target === back || event.target.closest('[data-cancel]')) return close();
      if (event.target.closest('[data-send]')) return submit();
      if (event.target.closest('[data-all]')) all.forEach(shot => { if (!making(shot.id)) picked.add(shot.id); });
      else if (event.target.closest('[data-none]')) picked.clear();
      else if (event.target.closest('.fix-shot:not(:disabled)')) { const id = event.target.closest('.fix-shot').dataset.shot; picked.has(id) ? picked.delete(id) : picked.add(id); }
      else return;
      refresh();
    });
    back.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit();
    });
    note.addEventListener('input', refresh);
    refresh();
    (document.getElementById(SEL.overlay) || document.body).append(back);
    strip.querySelector('.fix-shot.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
    note.focus();
  }

  // What is being made, for the cards' tags
  async function poll() {
    if (!doc()?.id) return;
    try {
      const next = await json(`api/previews/${encodeURIComponent(doc().id)}`);
      if (next.errors.length > seenErrors) say(next.errors.at(-1), 'error');
      seenErrors = next.errors.length;
      const changed = JSON.stringify([busy.queued, busy.current, busy.agent]) !== JSON.stringify([next.queued, next.current, next.agent]);
      busy = next;
      if (changed) { schedule(); dialogRefresh?.(); }
    } catch { /* the page keeps working without it */ }
  }
  setInterval(poll, 4000);

  let frame = 0;
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; for (const part of [briefToggle, toolbarButton, stopButton, approvalTools, cards, inspector, fixDialog]) { try { part(); } catch (error) { console.warn('[showrunner-projects] previews', error); } } }); };
  new MutationObserver(schedule).observe(document.getElementById(SEL.app) || document.body, { childList: true, subtree: true });
  if (overlay !== document.body) new MutationObserver(schedule).observe(overlay, { childList: true, subtree: true });
  schedule();
  poll();
}
