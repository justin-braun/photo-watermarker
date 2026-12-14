'use strict';
(function () {
  const { STYLES, newWatermark, normalizeWatermark, adviceFor } = window.WMConfig;
  const $ = (id) => document.getElementById(id);
  const baseName = (p) => p.split(/[\\/]/).pop();

  const state = { images: [], current: -1, wms: [], sel: -1, presets: {}, exporting: false };
  const RANGES = { margin: '%', offsetX: '%', offsetY: '%', scale: '%', rotation: '°', opacity: '%' };

  const sel = () => state.wms[state.sel];
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- images ---------- */
  function renderImages() {
    $('count').textContent = state.images.length || '';
    $('imgs').innerHTML = state.images.map((f, i) =>
      `<li role="option" tabindex="0" aria-selected="${i === state.current}" data-i="${i}" title="${esc(f)}"><span><span class="nm">${esc(baseName(f))}</span></span></li>`).join('');
    const n = state.images.length;
    $('export').textContent = n ? `Export ${n} image${n === 1 ? '' : 's'}` : 'Export';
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
    if (i < 0) { $('preview').hidden = true; $('empty').hidden = false; $('sFile').textContent = 'No image'; $('sDim').textContent = ''; $('sFmt').textContent = ''; return; }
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
  let previewTimer = 0, previewSeq = 0;
  function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(runPreview, 120); }
  async function runPreview() {
    if (state.current < 0) return;
    const seq = ++previewSeq;
    $('busy').hidden = false;
    const r = await window.api.preview(state.images[state.current], state.wms);
    if (seq !== previewSeq) return;
    $('busy').hidden = true;
    if (r.error) { showErrors([`Preview failed: ${r.error}`]); return; }
    showErrors([]);
    $('preview').src = r.dataUrl;
    $('preview').hidden = false;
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
    $('grid9').innerHTML = Array.from({ length: 9 }, (_, i) => `<button type="button" class="cell" data-p="${i}" aria-pressed="${w.position === i}" aria-label="Position ${i + 1}"></button>`).join('');
  }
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
    $('ttext').value = w.text; $('tfont').value = w.font; $('tcolor').value = w.color;
    $('tbold').checked = w.bold; $('titalic').checked = w.italic; $('tshadow').checked = w.shadow; $('tauto').checked = w.autoContrast;
    $('recolorOn').checked = w.recolor.enabled; $('recolor').value = w.recolor.color; $('tileOn').checked = w.tile.enabled;
    $('style').value = '';
    renderGrid(); showTips();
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
    renderList(); loadControls(); persist(); schedulePreview(); updateExportEnabled();
  }

  /* ---------- presets ---------- */
  function renderPresets(selected) {
    $('preset').innerHTML = '<option value="">Unsaved</option>' + Object.keys(state.presets).sort().map((n) => `<option ${n === selected ? 'selected' : ''}>${esc(n)}</option>`).join('');
  }
  function useWatermarks(list) {
    state.wms = list.map(normalizeWatermark);
    state.sel = state.wms.length ? 0 : -1;
    renderList(); if (sel()) loadControls();
    persist(); schedulePreview(); updateExportEnabled();
  }

  /* ---------- export ---------- */
  function updateExportEnabled() {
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
    const res = await window.api.startExport({ files: state.images, watermarks: state.wms, outDir: $('out').value, suffix: $('suffix').value, keepMetadata: $('meta').checked });
    state.exporting = false; $('cancel').hidden = true; updateExportEnabled();
    const bad = res.filter((r) => !r.ok);
    $('ptxt').textContent = `Done. ${res.length - bad.length} saved, ${bad.length} failed`;
    showErrors(bad.map((r) => `${baseName(r.input)}: ${r.error}`));
  }

  let persistTimer = 0;
  function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => window.api.setState({ watermarks: state.wms, outDir: $('out').value, suffix: $('suffix').value, keepMetadata: $('meta').checked, theme: document.documentElement.dataset.theme || '' }), 300);
  }

  /* ---------- wiring ---------- */
  function wire() {
    $('addFiles').onclick = async () => addImages(await window.api.addFiles());
    $('addFolder').onclick = async () => addImages(await window.api.addFolder());
    $('removeImg').onclick = () => { if (state.current < 0) return; state.images.splice(state.current, 1); state.current = Math.min(state.current, state.images.length - 1); renderImages(); selectImage(state.current); };
    $('clearImgs').onclick = () => { state.images = []; state.current = -1; renderImages(); selectImage(-1); };
    $('imgs').addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) selectImage(+li.dataset.i); });
    $('imgs').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { const li = e.target.closest('li'); if (li) { e.preventDefault(); selectImage(+li.dataset.i); } } });

    $('addImage').onclick = async () => { const f = await window.api.pickWatermark(); if (f) addWatermark('image', { file: f }); };
    $('addText').onclick = () => addWatermark('text', { text: 'Your name', font: 'Georgia', bold: false });
    $('browseWm').onclick = async () => { const f = await window.api.pickWatermark(); if (f && sel()) { sel().file = f; $('wfile').textContent = baseName(f); changed(); } };
    $('wmlist').addEventListener('click', (e) => {
      const t = e.target;
      if (t.dataset.del != null) { state.wms.splice(+t.dataset.del, 1); state.sel = Math.min(state.sel, state.wms.length - 1); renderList(); if (sel()) loadControls(); persist(); schedulePreview(); updateExportEnabled(); return; }
      if (t.dataset.up != null) { const i = +t.dataset.up; if (i > 0) { [state.wms[i - 1], state.wms[i]] = [state.wms[i], state.wms[i - 1]]; state.sel = i - 1; renderList(); persist(); schedulePreview(); } return; }
      if (t.dataset.on != null) { state.wms[+t.dataset.on].enabled = t.checked; changed({ keepStyle: true }); return; }
      const li = t.closest('li'); if (li) { state.sel = +li.dataset.i; renderList(); loadControls(); }
    });
    $('grid9').addEventListener('click', (e) => { const p = e.target.dataset.p; if (p == null) return; sel().position = +p; renderGrid(); changed(); });

    for (const k of Object.keys(RANGES)) $(k).addEventListener('input', function () { sel()[k] = +this.value; $('o-' + k).textContent = this.value + RANGES[k]; changed(); });
    $('gap').addEventListener('input', function () { sel().tile.gap = +this.value; $('o-gap').textContent = this.value + '%'; changed(); });
    $('tileOn').onchange = function () { sel().tile.enabled = this.checked; changed(); };
    $('recolorOn').onchange = function () { sel().recolor.enabled = this.checked; changed(); };
    $('recolor').oninput = function () { sel().recolor.color = this.value; sel().recolor.enabled = true; $('recolorOn').checked = true; changed(); };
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
    if (saved.outDir) $('out').value = saved.outDir;
    if (saved.suffix != null) $('suffix').value = saved.suffix;
    if (saved.keepMetadata === false) $('meta').checked = false;
    useWatermarks(saved.watermarks && saved.watermarks.length ? saved.watermarks : [newWatermark('text', { text: '© Your name' })]);
    renderImages();
  }
  window.__add = addImages; window.__addMark = addWatermark; window.__refresh = updateExportEnabled; // test hooks
  init();
})();
