'use strict';
// The Social mode panel and preview. renderer.js owns the photo list, stage and export bar.
window.createSocial = function createSocial(app) {
  const { PLATFORMS, FILLS, STYLES, styleDefaults, normalizeSocial, canvasFor, groupFor, computeLayout, gridCrop } = window.SocialConfig;
  const { state, $ } = app;

  // The simple Fill choices: each fits the whole photo onto the canvas, for portraits and landscapes alike.
  const LOOKS = { photo: { style: 'float', fill: 'photo' }, blur: { style: 'blur', fill: 'blur' }, white: { style: 'white', fill: 'white' }, black: { style: 'black', fill: 'black' } };

  let group = 'portrait'; // which settings the panel is editing
  let shown = null; // last preview result, with the layout the drag handle needs

  const settings = () => state.social;
  const curFile = () => state.images[state.current];
  let lastFile = null; // the photo the last preview showed
  /** True when the panel is editing the group of the photo on screen. */
  const onPhoto = () => !!shown && lastFile === curFile() && shown.group === group;
  const own = () => (onPhoto() ? state.photoStyles[lastFile] : undefined);
  const current = () => own() || settings()[group];

  /* ---------- panel ---------- */
  function fillOptions(select, entries, value) {
    select.replaceChildren(...entries.map(([v, label]) => new Option(label, v)));
    select.value = value;
  }

  function load() {
    const s = settings(), g = current(), style = STYLES[g.style];
    const canvas = canvasFor(s);
    $('sPlatform').value = s.platform;
    fillOptions($('sSize'), PLATFORMS[s.platform].sizes.map((z) => [z.id, `${z.label} (${z.w}×${z.h})`]), canvas.id);
    $('sPortrait').setAttribute('aria-pressed', group === 'portrait');
    $('sLandscape').setAttribute('aria-pressed', group === 'landscape');
    $('sStyle').value = g.style;
    for (const b of $('sLook').querySelectorAll('button')) {
      const l = LOOKS[b.dataset.look];
      b.setAttribute('aria-pressed', ['portrait', 'landscape'].every((k) => s[k].style === l.style && s[k].fill === l.fill));
    }
    $('sOwn').checked = !!own();
    $('sOwn').disabled = !onPhoto();

    const plain = !style.alwaysCrop; // full bleed and panorama have no border or fill
    $('sFillRow').hidden = !plain || g.style === 'blur';
    $('sBorderRow').hidden = style.border === null;
    $('sCropRow').hidden = !plain;
    for (const b of $('sFill').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.fill === g.fill);
    $('sColor').value = g.color;
    $('sColor').classList.toggle('on', g.fill === 'custom');
    $('sBorder').value = g.border; $('o-sBorder').textContent = g.border + '%';
    $('sCrop').checked = g.crop;

    $('sTitleRow').hidden = style.text !== 'title';
    $('sCaptionRow').hidden = style.text !== 'caption';
    $('sCreditRow').hidden = style.text !== 'info';
    $('sFontRow').hidden = style.text !== 'title' && style.text !== 'caption';
    $('sSlidesRow').hidden = !style.slides;
    for (const [id, key] of [['sTitle', 'title'], ['sCaption', 'caption'], ['sCredit', 'credit']]) if ($(id).value !== g[key]) $(id).value = g[key];
    showFont(g.font);
    $('sSlides').value = String(g.slides);

    $('sMarks').checked = s.watermarks;
    $('sPlace').value = s.wmPlace;
    $('sPlace').disabled = !s.watermarks;
    $('sGrid').checked = s.gridGuide;
    $('sGridRow').hidden = s.platform !== 'instagram' || canvas.id === 'story';
  }

  function changed() {
    state.social = normalizeSocial(state.social);
    load();
    app.persist();
    app.updateExport();
    app.schedulePreview();
  }
  const set = (patch) => { Object.assign(current(), patch); changed(); };

  function showFont(name) {
    const list = $('sFont');
    if (![...list.options].some((o) => o.value === name)) list.append(new Option(name, name));
    list.value = name;
  }
  function fonts(names) {
    $('sFont').replaceChildren(...names.map((f) => new Option(f, f)));
    showFont(current().font);
  }

  /** Edits one orientation's settings, and shows a photo of that orientation if there is one. */
  async function pickGroup(next) {
    group = next;
    load();
    if (shown && shown.group === next) return;
    for (let i = 0; i < state.images.length; i++) {
      const info = await window.api.inspect(state.images[i]);
      if (info.width && groupFor(info) === next) { app.selectImage(i); return; }
    }
  }

  /* ---------- preview ---------- */
  async function preview(file) {
    const r = await window.api.social.preview(file, settings(), state.wms, { overrides: state.overrides, focus: state.focus, photoStyles: state.photoStyles });
    if (curFile() !== file || state.mode !== 'social') return null;
    if (r.error) return r;
    shown = r;
    if (file !== lastFile) { lastFile = file; group = r.group; load(); }
    $('sWarn').textContent = r.warnings.join(' ');
    drawOverlay();
    return r;
  }

  const canDrag = () => !!shown && (shown.layout.crop.w < 0.999 || shown.layout.crop.h < 0.999);

  function drawOverlay() {
    const root = $('soverlay');
    root.replaceChildren();
    if (!shown) return;
    const l = shown.layout, s = settings(), canvas = canvasFor(s);
    const add = (cls, style) => { const d = document.createElement('div'); d.className = cls; Object.assign(d.style, style); root.appendChild(d); };
    for (let i = 1; i < l.slides; i++) add('slide-line', { left: (i / l.slides) * 100 + '%' });
    if (s.gridGuide && s.platform === 'instagram' && canvas.id !== 'story') {
      const cut = gridCrop(canvas);
      // the grid tile shows the first slide of a panorama
      if (cut.x) for (const at of [0, 1 - cut.x]) add('grid-cut v', { left: (at / l.slides) * 100 + '%', width: (cut.x / l.slides) * 100 + '%' });
      if (cut.y) for (const side of ['top', 'bottom']) add('grid-cut h', { [side]: 0, height: cut.y * 100 + '%' });
    }
    root.classList.toggle('draggable', canDrag());
    root.tabIndex = canDrag() ? 0 : -1;
    root.setAttribute('aria-label', canDrag() ? 'Move the photo inside its frame. Drag or use the arrow keys.' : 'Post preview');
  }

  /* ---------- moving a cropped photo ---------- */
  /** Shifts the visible part of the photo; dx and dy are fractions of the photo's slot. */
  function move(from, dx, dy) {
    const l = shown.layout, f = curFile();
    const axis = (start, size, delta) => (size > 0.999 ? 0.5 : Math.min(1, Math.max(0, (start - delta * size) / (1 - size))));
    state.focus[f] = { x: axis(from.x, l.crop.w, dx), y: axis(from.y, l.crop.h, dy) };
  }
  /** The crop in effect right now, which may be newer than the last rendered one. */
  function cropNow() {
    const f = curFile(), l = shown.layout;
    const focus = state.focus[f] || { x: 0.5, y: 0.5 };
    return { x: (1 - l.crop.w) * focus.x, y: (1 - l.crop.h) * focus.y };
  }

  function wire() {
    fillOptions($('sStyle'), Object.entries(STYLES).map(([id, s]) => [id, s.label]), 'thin');
    for (const [name, color] of Object.entries(FILLS)) $('sFill').querySelector(`[data-fill="${name}"]`).style.background = color;

    $('sPlatform').onchange = function () { state.social.platform = this.value; changed(); };
    $('sSize').onchange = function () { state.social.size[state.social.platform] = this.value; changed(); };
    $('sOwn').onchange = function () {
      if (!onPhoto()) return;
      if (this.checked) state.photoStyles[lastFile] = { ...settings()[group] };
      else delete state.photoStyles[lastFile];
      app.renderImages();
      changed();
    };
    $('sLook').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const l = LOOKS[b.dataset.look];
      for (const k of ['portrait', 'landscape']) Object.assign(settings()[k], styleDefaults(l.style, k), { border: 0, fill: l.fill, crop: false });
      changed();
    });
    $('sPortrait').onclick = () => pickGroup('portrait');
    $('sLandscape').onclick = () => pickGroup('landscape');
    $('sStyle').onchange = function () { set(styleDefaults(this.value, group)); };
    $('sFill').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) set({ fill: b.dataset.fill }); });
    $('sColor').oninput = function () { set({ fill: 'custom', color: this.value }); };
    $('sBorder').oninput = function () { set({ border: +this.value }); };
    $('sThin').onclick = () => set({ border: 3 });
    $('sWide').onclick = () => set({ border: 10 });
    $('sCrop').onchange = function () { set({ crop: this.checked }); };
    $('sTitle').oninput = function () { set({ title: this.value }); };
    $('sCaption').oninput = function () { set({ caption: this.value }); };
    $('sCredit').oninput = function () { set({ credit: this.value }); };
    $('sFont').onchange = function () { set({ font: this.value }); };
    $('sSlides').onchange = function () { set({ slides: +this.value }); };
    $('sMarks').onchange = function () { state.social.watermarks = this.checked; changed(); };
    $('sPlace').onchange = function () { state.social.wmPlace = this.value; changed(); };
    $('sGrid').onchange = function () { state.social.gridGuide = this.checked; load(); drawOverlay(); app.persist(); };

    const root = $('soverlay');
    let drag = null;
    root.addEventListener('pointerdown', (e) => {
      if (!canDrag()) return;
      const rect = root.getBoundingClientRect(), l = shown.layout;
      drag = { x: e.clientX, y: e.clientY, from: cropNow(), w: (l.photo.width / l.width) * rect.width, h: (l.photo.height / l.height) * rect.height };
      root.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    root.addEventListener('pointermove', (e) => {
      if (!drag) return;
      move(drag.from, (e.clientX - drag.x) / drag.w, (e.clientY - drag.y) / drag.h);
      app.schedulePreview();
    });
    const end = () => { if (drag) { drag = null; app.persist(); } };
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', end);
    root.addEventListener('keydown', (e) => {
      if (!canDrag() || !e.key.startsWith('Arrow')) return;
      e.preventDefault();
      const step = e.shiftKey ? 0.1 : 0.02;
      move(cropNow(), e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0);
      app.persist(); app.schedulePreview();
    });
    $('sCenter').onclick = () => { delete state.focus[curFile()]; app.persist(); app.schedulePreview(); };
  }

  wire();
  return {
    load,
    preview,
    fonts,
    clear() { shown = null; lastFile = null; $('sWarn').textContent = ''; drawOverlay(); },
    platformLabel: () => PLATFORMS[settings().platform].label,
    layoutFor: (src) => computeLayout(src, canvasFor(settings()), settings()[groupFor(src)]), // test hook
  };
};
