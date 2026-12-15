'use strict';
(function () {
  const { STYLES, newWatermark, normalizeWatermark, adviceFor } = window.WMConfig;
  const { FILLS } = window.SocialConfig; // recolor offers the same swatches as the Social fill
  const $ = (id) => document.getElementById(id);
  const baseName = (p) => p.split(/[\\/]/).pop();

  const state = { images: [], current: -1, wms: [], sel: -1, presets: {}, exporting: false, overrides: {}, boxes: [], imgSize: null, mode: 'watermark', social: window.SocialConfig.normalizeSocial(), focus: {}, photoStyles: {} };
  let social = null; // Social mode panel, created in init
  const RANGES = { margin: '%', offsetX: '%', offsetY: '%', scale: '%', rotation: '°', opacity: '%' };

  const sel = () => state.wms[state.sel];
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- images ---------- */
  /** Marks photos that differ from the rest: own post settings, or own watermark position. */
  function dotFor(f) {
    const label = state.mode === 'social' ? state.photoStyles[f] && 'Own post settings' : hasCustom(f) && 'Custom watermark position';
    return label ? `<span class="dot" title="${label}" aria-label="${label}">\u25cf</span>` : '';
  }
  function renderImages() {
    $('count').textContent = state.images.length || '';
    $('imgs').innerHTML = state.images.map((f, i) =>
      `<li role="option" tabindex="0" aria-selected="${i === state.current}" data-i="${i}" title="${esc(f)}"><span><span class="nm">${esc(baseName(f))}${dotFor(f)}</span></span></li>`).join('');
    const n = state.images.length;
    $('empty').hidden = n > 0;
    updateExportEnabled();
  }
  function addImages(list) {
    const have = new Set(state.images);
    for (const f of list) if (!have.has(f)) state.images.push(f);
    if (state.current < 0 && state.images.length) state.current = 0;
    renderImages();
    selectImage(state.current);
  }
  async function selectImage(i) {
    state.current = i;
    renderImages();
    if (i < 0) { if (social) social.clear(); $('pwrap').hidden = true; $('empty').hidden = false; $('sFile').textContent = 'No image'; $('sDim').textContent = ''; $('sFmt').textContent = ''; return; }
    const f = state.images[i];
    $('sFile').textContent = baseName(f);
    const info = await window.api.inspect(f);
    if (state.images[state.current] !== f) return;
    $('sDim').textContent = info.width ? `${info.width} x ${info.height}` : '';
    $('sFmt').textContent = info.error ? info.error : describe(info);
    schedulePreview();
  }
  function describe(i) {
    if (i.format === 'jpeg') return `JPEG${i.quality ? ', est. quality ' + i.quality : ''}${i.subsampling ? ', ' + i.subsampling : ''}`;
    if (i.format === 'heic') return 'HEIC, exports as JPEG';
    return (i.format || '').toUpperCase();
  }

  /* ---------- preview ---------- */
  // Renders continuously while a slider or watermark is being dragged: one render runs at a time,
  // and if anything changed meanwhile the next one starts as soon as it finishes.
  let previewBusy = false, previewDirty = false;
  async function schedulePreview() {
    previewDirty = true;
    if (previewBusy) return;
    previewBusy = true;
    const slow = setTimeout(() => { $('busy').hidden = false; }, 400);
    try {
      while (previewDirty) { previewDirty = false; await runPreview(); }
    } finally {
      previewBusy = false;
      clearTimeout(slow); $('busy').hidden = true;
    }
  }
  async function runPreview() {
    const file = state.images[state.current];
    if (!file) return;
    const mode = state.mode;
    const r = mode === 'social' ? await social.preview(file) : await window.api.preview(file, state.wms, state.overrides);
    if (!r || state.images[state.current] !== file || state.mode !== mode) return;
    if (r.error) { showErrors([`Preview failed: ${r.error}`]); return; }
    showErrors([]);
    state.imgSize = { w: r.width, h: r.height };
    $('preview').src = r.dataUrl;
    $('pwrap').hidden = false;
    fitPreview();
    if (mode === 'social') return;
    state.boxes = r.boxes || [];
    renderBoxes();
  }

  /* ---------- drag to position ---------- */
  const curFile = () => state.images[state.current];
  const overrideFor = (w) => (state.overrides[curFile()] || {})[w.id];
  const hasCustom = (f) => Object.values(state.overrides[f] || {}).some((v) => v && typeof v === 'object');
  /** The custom position in effect for the watermark on the current photo, or null. */
  const effectiveCustom = (w) => { const o = overrideFor(w); return o === undefined ? w.custom : (o || null); };
  function setOverride(w, value) {
    const f = curFile(); if (!f) return;
    const m = state.overrides[f] || (state.overrides[f] = {});
    if (value === undefined) delete m[w.id]; else m[w.id] = value;
    if (!Object.keys(m).length) delete state.overrides[f];
  }
  function fitPreview() {
    if (!state.imgSize) return;
    const box = $('stagebox'); const pad = 40;
    const k = Math.min((box.clientWidth - pad) / state.imgSize.w, (box.clientHeight - pad) / state.imgSize.h);
    $('pwrap').style.width = Math.max(1, Math.floor(state.imgSize.w * k)) + 'px';
    $('pwrap').style.height = Math.max(1, Math.floor(state.imgSize.h * k)) + 'px';
  }
  // Handles are updated in place so the one being dragged or focused survives a re-render.
  function renderBoxes() {
    const root = $('boxes');
    const selId = sel() && sel().id;
    const old = new Map([...root.querySelectorAll('.mbox')].map((el) => [el.dataset.id, el]));
    state.boxes.forEach((b, order) => {
      const w = state.wms.find((x) => x.id === b.id);
      const label = w ? (w.type === 'text' ? w.text : baseName(w.file || 'watermark')) : 'watermark';
      let el = old.get(b.id);
      old.delete(b.id);
      if (!el) {
        el = document.createElement('div');
        el.tabIndex = 0; el.dataset.id = b.id; el.setAttribute('role', 'button');
        root.appendChild(el);
      }
      el.className = 'mbox' + (b.id === selId ? ' sel' : '');
      el.style.zIndex = order + 1; // the mark drawn on top is the one grabbed
      el.setAttribute('aria-label', `Move watermark ${label}. Arrow keys nudge.`);
      if (!(drag && drag.el === el)) Object.assign(el.style, { left: b.x * 100 + '%', top: b.y * 100 + '%' });
      Object.assign(el.style, { width: b.w * 100 + '%', height: b.h * 100 + '%' });
    });
    old.forEach((el) => el.remove());
  }
  let drag = null;
  const SNAP_PX = 8;
  function snap(v, targets, pxPerUnit, off) {
    // v is the box's left/top edge (fraction); off shifts it to the edge/center being compared
    let best = null;
    for (const t of targets) { const d = Math.abs(v + off - t) * pxPerUnit; if (d <= SNAP_PX && (!best || d < best.d)) best = { d, t }; }
    return best ? { value: best.t - off, at: best.t } : null;
  }
  function guides(list) {
    $('boxes').querySelectorAll('.guide').forEach((g) => g.remove());
    for (const g of list) { const d = document.createElement('div'); d.className = 'guide ' + g.axis; d.style[g.axis === 'v' ? 'left' : 'top'] = g.at * 100 + '%'; $('boxes').appendChild(d); }
  }
  const centerOf = (cx, cy) => ({ x: +cx.toFixed(4), y: +cy.toFixed(4) });
  function commitCenter(w, cx, cy) {
    setOverride(w, centerOf(cx, cy));
    $('style').value = '';
    renderCustomControls(); renderGrid(); renderImages(); persist(); schedulePreview();
  }
  $('boxes').addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.mbox'); if (!el) return;
    const i = state.wms.findIndex((w) => w.id === el.dataset.id);
    if (i < 0) return;
    if (state.sel !== i) { state.sel = i; renderList(); loadControls(); renderBoxes(); }
    const b = state.boxes.find((x) => x.id === el.dataset.id);
    const rect = $('pwrap').getBoundingClientRect();
    drag = { el, w: state.wms[i], b, sx: e.clientX, sy: e.clientY, rect, x: b.x, y: b.y, moved: false };
    el.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  $('boxes').addEventListener('pointermove', (e) => {
    if (!drag) return;
    const { b, rect, w } = drag;
    drag.moved = drag.moved || Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 2;
    let x = Math.min(1 - b.w, Math.max(0, drag.x + (e.clientX - drag.sx) / rect.width));
    let y = Math.min(1 - b.h, Math.max(0, drag.y + (e.clientY - drag.sy) / rect.height));
    const g = [];
    if (!e.shiftKey) {
      const mx = w.margin / 100, my = (w.margin / 100) * (rect.width / rect.height);
      const sx = snap(x, [0.5, mx, 1 - mx], rect.width, b.w / 2) || snap(x, [mx, 1 - mx, 0.5], rect.width, 0) || snap(x, [1 - mx, mx], rect.width, b.w);
      const sy = snap(y, [0.5, my, 1 - my], rect.height, b.h / 2) || snap(y, [my, 1 - my], rect.height, 0) || snap(y, [1 - my, my], rect.height, b.h);
      if (sx) { x = Math.min(1 - b.w, Math.max(0, sx.value)); g.push({ axis: 'v', at: sx.at }); }
      if (sy) { y = Math.min(1 - b.h, Math.max(0, sy.value)); g.push({ axis: 'h', at: sy.at }); }
    }
    drag.cur = { x, y };
    Object.assign(drag.el.style, { left: x * 100 + '%', top: y * 100 + '%' });
    guides(g);
    if (drag.moved) { setOverride(w, centerOf(x + b.w / 2, y + b.h / 2)); schedulePreview(); }
  });
  const endDrag = () => {
    if (!drag) return;
    const d = drag; drag = null; guides([]);
    if (d.moved && d.cur) commitCenter(d.w, d.cur.x + d.b.w / 2, d.cur.y + d.b.h / 2);
  };
  $('boxes').addEventListener('pointerup', endDrag);
  $('boxes').addEventListener('pointercancel', endDrag);
  $('boxes').addEventListener('keydown', (e) => {
    const el = e.target.closest('.mbox'); if (!el || !e.key.startsWith('Arrow')) return;
    const w = state.wms.find((x) => x.id === el.dataset.id), b = state.boxes.find((x) => x.id === el.dataset.id);
    if (!w || !b) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.02 : 0.005;
    let cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    if (e.key === 'ArrowLeft') cx -= step; else if (e.key === 'ArrowRight') cx += step;
    else if (e.key === 'ArrowUp') cy -= step; else if (e.key === 'ArrowDown') cy += step;
    cx = Math.min(1 - b.w / 2, Math.max(b.w / 2, cx)); cy = Math.min(1 - b.h / 2, Math.max(b.h / 2, cy));
    b.x = cx - b.w / 2; b.y = cy - b.h / 2; // keep following keystrokes before the re-render lands
    Object.assign(el.style, { left: b.x * 100 + '%', top: b.y * 100 + '%' });
    commitCenter(w, cx, cy);
  });
  window.addEventListener('resize', fitPreview);

  function renderCustomControls() {
    const w = sel(); const row = $('customRow');
    if (!w) { row.hidden = true; return; }
    row.hidden = false;
    const active = !!effectiveCustom(w);
    const photoOverride = overrideFor(w) !== undefined;
    $('customNote').textContent = w.tile.enabled ? 'Tiled marks cover the whole photo, so they cannot be dragged. Turn off Tile to place this mark by hand.'
      : active ? (photoOverride ? 'Custom position on this photo only.' : 'Custom position on every photo without its own.')
      : 'Drag the mark on the photo to place it, or use the arrow keys when it is focused.';
    $('resetPhoto').disabled = !photoOverride;
    $('applyAll').disabled = !active || w.tile.enabled;
    $('resetAll').disabled = !w.custom && !Object.values(state.overrides).some((m) => m && m[w.id] !== undefined);
  }

  /* ---------- watermarks ---------- */
  function renderList() {
    $('wmlist').innerHTML = state.wms.map((w, i) => {
      const label = w.type === 'text' ? `Aa ${w.text || '(empty)'}` : (w.file ? baseName(w.file) : '(choose image)');
      return `<li role="option" tabindex="0" aria-selected="${i === state.sel}" data-i="${i}"><span class="grip" aria-hidden="true">⋮⋮</span><input type="checkbox" data-on="${i}" ${w.enabled ? 'checked' : ''} aria-label="Show watermark ${i + 1}"><span class="nm">${i + 1}. ${esc(label)}</span><button type="button" data-up="${i}" aria-label="Move up">↑</button><button type="button" data-del="${i}" aria-label="Remove watermark ${i + 1}">×</button></li>`;
    }).join('');
    $('ctl').hidden = state.sel < 0;
  }
  function renderGrid() {
    const w = sel();
    $('grid9').innerHTML = Array.from({ length: 9 }, (_, i) => `<button type="button" class="cell" data-p="${i}" aria-pressed="${!effectiveCustom(w) && w.position === i}" aria-label="Position ${i + 1}"></button>`).join('');
  }
  /* ---------- fonts ---------- */
  // The options in index.html are the fallback if the system list cannot be read.
  function showFont(name) {
    const list = $('tfont');
    list.querySelector('option[data-missing]')?.remove();
    if (![...list.options].some((o) => o.value === name)) {
      const o = new Option(`${name} (not available)`, name); // e.g. a preset from another computer
      o.dataset.missing = '1';
      list.prepend(o);
    }
    list.value = name;
  }
  async function loadFonts() {
    const fonts = await window.api.listFonts();
    if (fonts.length) {
      $('tfont').replaceChildren(...fonts.map((f) => new Option(f, f)));
      if (sel()) showFont(sel().font);
      social.fonts(fonts);
    }
    window.__fontsReady = true; // test hook
  }

  function showRecolor({ enabled, color, auto }) {
    const picked = !enabled ? 'original' : auto ? 'auto' : Object.keys(FILLS).find((n) => FILLS[n] === color.toLowerCase());
    for (const b of $('recolor').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.recolor === picked);
    $('recolorColor').value = color;
    $('recolorColor').classList.toggle('on', !picked);
  }
  function setRecolor(patch) { Object.assign(sel().recolor, patch); showRecolor(sel().recolor); changed(); }

  function loadControls() {
    const w = sel();
    if (!w) return;
    for (const k of Object.keys(RANGES)) { $(k).value = w[k]; $('o-' + k).textContent = w[k] + RANGES[k]; }
    $('gap').value = w.tile.gap; $('o-gap').textContent = w.tile.gap + '%';
    const text = w.type === 'text';
    $('imgBlock').style.display = text ? 'none' : 'flex';
    $('textBlock').style.display = text ? 'grid' : 'none';
    $('recolorRow').style.display = text ? 'none' : 'grid';
    $('wfile').textContent = w.file ? baseName(w.file) : 'No image chosen';
    $('ttext').value = w.text; showFont(w.font); $('tcolor').value = w.color;
    $('tbold').checked = w.bold; $('titalic').checked = w.italic; $('tshadow').checked = w.shadow; $('tauto').checked = w.autoContrast;
    showRecolor(w.recolor); $('tileOn').checked = w.tile.enabled;
    $('style').value = '';
    renderGrid(); renderCustomControls(); showTips();
  }
  function showTips() {
    const w = sel();
    if (!w) return;
    const t = adviceFor(normalizeWatermark(w));
    $('tip').textContent = t.length ? t.join(' ') : 'Looks balanced. White with a soft shadow suits most photos.';
  }
  function changed(opts = {}) {
    if (!opts.keepStyle) $('style').value = '';
    showTips(); renderList(); persist(); schedulePreview(); updateExportEnabled();
  }
  function addWatermark(type, overrides) {
    state.wms.push(newWatermark(type, overrides));
    state.sel = state.wms.length - 1;
    renderList(); loadControls(); renderBoxes(); persist(); schedulePreview(); updateExportEnabled();
  }

  /* ---------- presets ---------- */
  function renderPresets(selected) {
    $('preset').innerHTML = '<option value="">Unsaved</option>' + Object.keys(state.presets).sort().map((n) => `<option ${n === selected ? 'selected' : ''}>${esc(n)}</option>`).join('');
  }
  function useWatermarks(list) {
    state.wms = list.map(normalizeWatermark);
    state.sel = state.wms.length ? 0 : -1;
    renderList(); if (sel()) loadControls();
    renderBoxes();
    persist(); schedulePreview(); updateExportEnabled();
  }

  /* ---------- export ---------- */
  function updateExportEnabled() {
    const n = state.images.length, inSocial = state.mode === 'social' && social;
    $('export').textContent = !n ? 'Export' : inSocial ? `Export ${n} for ${social.platformLabel()}` : `Export ${n} image${n === 1 ? '' : 's'}`;
    if (inSocial) {
      $('export').disabled = state.exporting || !n || !$('out').value;
      $('export').title = $('export').disabled && !state.exporting ? (!n ? 'Add photos first' : 'Choose an output folder') : '';
      return;
    }
    const hasMarks = state.wms.some((w) => w.enabled && (w.type === 'text' ? w.text.trim() : w.file));
    $('export').disabled = state.exporting || !state.images.length || !$('out').value || !hasMarks;
    $('export').title = $('export').disabled && !state.exporting
      ? (!state.images.length ? 'Add photos first' : !hasMarks ? 'Add a watermark with an image or text' : 'Choose an output folder') : '';
  }
  function showErrors(list) { $('errors').innerHTML = list.map((e) => `<div>${esc(e)}</div>`).join(''); }
  async function startExport() {
    state.exporting = true; updateExportEnabled();
    $('cancel').hidden = false; $('prog').style.width = '0'; showErrors([]);
    $('ptxt').textContent = `0 of ${state.images.length}`;
    const common = { files: state.images, watermarks: state.wms, outDir: $('out').value, overrides: state.overrides };
    const res = state.mode === 'social'
      ? await window.api.social.export({ ...common, social: state.social, focus: state.focus, photoStyles: state.photoStyles })
      : await window.api.startExport({ ...common, suffix: $('suffix').value, keepMetadata: $('meta').checked });
    state.exporting = false; $('cancel').hidden = true; updateExportEnabled();
    if (res.canceled) { $('ptxt').textContent = 'Export canceled'; return; }
    const bad = res.filter((r) => !r.ok);
    $('ptxt').textContent = `Done. ${res.length - bad.length} saved, ${bad.length} failed`;
    showErrors([...bad.map((r) => `${baseName(r.input)}: ${r.error}`), ...res.flatMap((r) => r.warnings || [])]);
  }

  /* ---------- modes ---------- */
  function setMode(mode) {
    state.mode = mode === 'social' ? 'social' : 'watermark';
    const inSocial = state.mode === 'social';
    document.body.dataset.mode = state.mode;
    $('modeWatermark').setAttribute('aria-pressed', !inSocial);
    $('modeSocial').setAttribute('aria-pressed', inSocial);
    $('socialPanel').hidden = !inSocial;
    $('wmPanel').hidden = inSocial;
    showErrors([]);
    if (!state.exporting) { $('ptxt').textContent = 'Ready'; $('prog').style.width = '0'; }
    if (inSocial) social.load();
    renderImages(); persist(); schedulePreview();
  }

  let persistTimer = 0;
  function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => window.api.setState({ watermarks: state.wms, overrides: state.overrides, mode: state.mode, social: state.social, focus: state.focus, photoStyles: state.photoStyles, outDir: $('out').value, suffix: $('suffix').value, keepMetadata: $('meta').checked, theme: document.documentElement.dataset.theme || '' }), 300);
  }

  /* ---------- wiring ---------- */
  function wire() {
    $('addFiles').onclick = async () => addImages(await window.api.addFiles());
    $('addFolder').onclick = async () => addImages(await window.api.addFolder());
    $('removeImg').onclick = () => { if (state.current < 0) return; state.images.splice(state.current, 1); state.current = Math.min(state.current, state.images.length - 1); renderImages(); selectImage(state.current); };
    $('clearImgs').onclick = () => { state.images = []; state.current = -1; renderImages(); selectImage(-1); };
    $('imgs').addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) selectImage(+li.dataset.i); });
    $('imgs').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { const li = e.target.closest('li'); if (li) { e.preventDefault(); selectImage(+li.dataset.i); } } });

    $('modeWatermark').onclick = () => setMode('watermark');
    $('modeSocial').onclick = () => setMode('social');
    $('addImage').onclick = async () => { const f = await window.api.pickWatermark(); if (f) addWatermark('image', { file: f }); };
    $('addText').onclick = () => addWatermark('text', { text: 'Your name', font: 'Georgia', bold: false });
    $('browseWm').onclick = async () => { const f = await window.api.pickWatermark(); if (f && sel()) { sel().file = f; $('wfile').textContent = baseName(f); changed(); } };
    $('wmlist').addEventListener('click', (e) => {
      const t = e.target;
      if (t.dataset.del != null) { state.wms.splice(+t.dataset.del, 1); state.sel = Math.min(state.sel, state.wms.length - 1); renderList(); if (sel()) loadControls(); renderBoxes(); persist(); schedulePreview(); updateExportEnabled(); return; }
      if (t.dataset.up != null) { const i = +t.dataset.up; if (i > 0) { [state.wms[i - 1], state.wms[i]] = [state.wms[i], state.wms[i - 1]]; state.sel = i - 1; renderList(); persist(); schedulePreview(); } return; }
      if (t.dataset.on != null) { state.wms[+t.dataset.on].enabled = t.checked; changed({ keepStyle: true }); return; }
      const li = t.closest('li'); if (li) { state.sel = +li.dataset.i; renderList(); loadControls(); renderBoxes(); }
    });
    $('grid9').addEventListener('click', (e) => {
      const p = e.target.dataset.p; if (p == null) return;
      const w = sel(); w.position = +p;
      setOverride(w, w.custom ? false : undefined); // back to the preset position on this photo
      renderGrid(); renderCustomControls(); renderImages(); changed();
    });
    $('resetPhoto').onclick = () => { setOverride(sel(), undefined); renderCustomControls(); renderGrid(); renderImages(); persist(); schedulePreview(); };
    $('applyAll').onclick = () => {
      const w = sel(), c = effectiveCustom(w); if (!c) return;
      w.custom = { ...c };
      for (const f of Object.keys(state.overrides)) { delete state.overrides[f][w.id]; if (!Object.keys(state.overrides[f]).length) delete state.overrides[f]; }
      renderCustomControls(); renderImages(); persist(); schedulePreview();
    };
    $('resetAll').onclick = () => {
      const w = sel(); w.custom = null;
      for (const f of Object.keys(state.overrides)) { delete state.overrides[f][w.id]; if (!Object.keys(state.overrides[f]).length) delete state.overrides[f]; }
      renderCustomControls(); renderGrid(); renderImages(); persist(); schedulePreview();
    };

    for (const k of Object.keys(RANGES)) $(k).addEventListener('input', function () { sel()[k] = +this.value; $('o-' + k).textContent = this.value + RANGES[k]; changed(); });
    $('gap').addEventListener('input', function () { sel().tile.gap = +this.value; $('o-gap').textContent = this.value + '%'; changed(); });
    $('tileOn').onchange = function () { sel().tile.enabled = this.checked; renderCustomControls(); changed(); };
    for (const [name, color] of Object.entries(FILLS)) $('recolor').querySelector(`[data-recolor="${name}"]`).style.background = color;
    $('recolor').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const pick = b.dataset.recolor;
      if (pick === 'original') setRecolor({ enabled: false, auto: false });
      else if (pick === 'auto') setRecolor({ enabled: true, auto: true });
      else setRecolor({ enabled: true, auto: false, color: FILLS[pick] });
    });
    $('recolorColor').oninput = function () { setRecolor({ enabled: true, auto: false, color: this.value }); };
    [['ttext', 'text', 'value'], ['tfont', 'font', 'value'], ['tcolor', 'color', 'value'], ['tbold', 'bold', 'checked'], ['titalic', 'italic', 'checked'], ['tshadow', 'shadow', 'checked'], ['tauto', 'autoContrast', 'checked']]
      .forEach(([id, key, prop]) => $(id).addEventListener('input', function () { sel()[key] = this[prop]; changed(); }));
    $('style').onchange = function () {
      const st = STYLES[this.value]; if (!st || !sel()) return;
      const w = sel(); Object.assign(w, JSON.parse(JSON.stringify(st)));
      if (w.type === 'text' && this.value === 'corner') w.scale = 28;
      const v = this.value; loadControls(); $('style').value = v; changed({ keepStyle: true });
    };

    $('browseOut').onclick = async () => { const d = await window.api.pickOutput(); if (d) { $('out').value = d; persist(); updateExportEnabled(); } };
    $('suffix').oninput = persist; $('meta').onchange = persist;
    $('export').onclick = startExport;
    $('cancel').onclick = () => window.api.cancelExport();
    window.api.onProgress((p) => { $('prog').style.width = (p.done / p.total * 100) + '%'; $('ptxt').textContent = `${p.done} of ${p.total}`; });

    $('preset').onchange = function () { const p = state.presets[this.value]; if (p) useWatermarks(p.watermarks); };
    $('presetSave').onclick = async () => {
      const name = ($('preset').value || prompt_name());
      if (!name) return;
      state.presets = await window.api.presets.save(name, { watermarks: state.wms }); renderPresets(name);
    };
    $('presetDelete').onclick = async () => { const n = $('preset').value; if (n) { state.presets = await window.api.presets.remove(n); renderPresets(''); } };
    $('presetExport').onclick = () => window.api.presets.exportFile($('preset').value || 'preset', { watermarks: state.wms });
    $('presetImport').onclick = async () => {
      const r = await window.api.presets.importFile(); if (!r) return;
      if (r.error) return showErrors([r.error]);
      state.presets = await window.api.presets.save(r.name, { watermarks: r.watermarks }); renderPresets(r.name); useWatermarks(r.watermarks);
    };
    $('theme').onclick = () => { const r = document.documentElement; const dark = r.dataset.theme === 'dark' || (!r.dataset.theme && matchMedia('(prefers-color-scheme:dark)').matches); r.dataset.theme = dark ? 'light' : 'dark'; persist(); };

    const box = $('stagebox');
    window.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drag'); });
    window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) box.classList.remove('drag'); });
    window.addEventListener('drop', async (e) => {
      e.preventDefault(); box.classList.remove('drag');
      const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
      if (paths.length) addImages(await window.api.collect(paths));
    });
    // Menu items press the matching button, so both behave the same.
    window.api.onMenu((id) => {
      const button = $(id);
      if (button.disabled) { if (button.title) showErrors([button.title]); return; }
      button.click();
    });
    window.api.onUpdate((v) => { $('updateText').textContent = `Version ${v} is ready. Restart to update.`; $('updateBanner').hidden = false; });
    $('updateBtn').onclick = () => window.api.installUpdate();
  }
  // Electron has no window.prompt; derive a name instead.
  function prompt_name() { let n = 1; while (state.presets['Preset ' + n]) n++; return 'Preset ' + n; }

  async function init() {
    wire();
    const saved = await window.api.getState();
    state.presets = await window.api.presets.list(); renderPresets('');
    if (saved.theme) document.documentElement.dataset.theme = saved.theme;
    state.overrides = saved.overrides || {};
    if (saved.outDir) $('out').value = saved.outDir;
    if (saved.suffix != null) $('suffix').value = saved.suffix;
    if (saved.keepMetadata === false) $('meta').checked = false;
    useWatermarks(saved.watermarks && saved.watermarks.length ? saved.watermarks : [newWatermark('text', { text: '© Your name' })]);
    state.social = window.SocialConfig.normalizeSocial(saved.social);
    state.focus = saved.focus || {};
    state.photoStyles = saved.photoStyles || {};
    social = window.createSocial({ state, $, persist, schedulePreview, selectImage, renderImages, updateExport: updateExportEnabled });
    social.load();
    setMode(saved.mode);
    renderImages();
    loadFonts();
  }
  window.__add = addImages; window.__addMark = addWatermark; window.__refresh = updateExportEnabled; window.__state = state; // test hooks
  init();
})();
