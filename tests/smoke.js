'use strict';
// End-to-end smoke test: launches the real Electron app and exports through the UI.
// Run on Linux with: xvfb-run -a node tests/smoke.js
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const { tmp, makePhoto, makeLogo } = require('./helpers');

(async () => {
  const dir = tmp();
  const photos = path.join(dir, 'photos'); const out = path.join(dir, 'out'); fs.mkdirSync(photos);
  for (let i = 1; i <= 3; i++) await (await makePhoto(1600, 1000)).jpeg({ quality: 90 }).toFile(path.join(photos, `IMG_${i}.jpg`));
  const logo = await makeLogo(path.join(dir, 'logo.png'), 400, 160, '#ffffff');
  const app = await electron.launch({ executablePath: process.env.APP_EXE || require('electron'), args: process.env.APP_EXE ? ['--no-sandbox'] : ['.', '--no-sandbox'], env: { ...process.env, ELECTRON_USER_DATA: path.join(dir, 'ud') } });
  const win = await app.firstWindow();
  const errs = []; win.on('pageerror', (e) => errs.push(e.message));
  await win.waitForSelector('#wmlist li');
  const launched = Date.now();
  await win.waitForFunction(() => window.__fontsReady, null, { timeout: 60000 });
  console.log(`font list ready after ${Date.now() - launched} ms`);
  // the version is in the title bar and in Help > About
  const version = require('../package.json').version;
  const info = await app.evaluate(async ({ Menu, dialog, BrowserWindow }) => {
    let text = null;
    dialog.showMessageBox = async (_w, o) => { text = o.detail; return { response: 0 }; };
    await Menu.getApplicationMenu().getMenuItemById('about').click();
    return { title: BrowserWindow.getAllWindows()[0].getTitle(), about: text };
  });
  if (!info.title.endsWith(version) || !info.about.includes(`Version ${version}`) || !/MIT License/.test(info.about)) throw new Error('version: ' + JSON.stringify(info));
  // Help > Check for Updates exists, and from a non-installed build explains why it can't update
  const shown = await app.evaluate(async ({ Menu, dialog }) => {
    const item = Menu.getApplicationMenu().getMenuItemById('check-updates');
    let text = null;
    dialog.showMessageBox = async (_w, o) => { text = o.detail; return { response: 0 }; };
    await item.click();
    return { label: item.label, text };
  });
  if (!/Check for Updates/.test(shown.label) || !/installed copies/.test(shown.text || '')) throw new Error('update menu item: ' + JSON.stringify(shown));

  // the menus have the standard names and no developer items, and File > Add Folder works
  const menus = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((m) => ({
    label: m.label.replace('&', ''), roles: m.submenu.items.map((i) => String(i.role || '').toLowerCase()),
  })));
  const menuNames = menus.map((m) => m.label).filter((n) => process.platform !== 'darwin' || n !== menus[0].label);
  if (menuNames.join() !== 'File,Edit,View,Tools,Window,Help') throw new Error('menus: ' + menuNames);
  const dev = menus.flatMap((m) => m.roles).filter((r) => /devtools|reload/.test(r));
  if (dev.length) throw new Error('developer menu items: ' + dev);
  await app.evaluate(({ Menu, dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] });
    Menu.getApplicationMenu().getMenuItemById('addFolder').click();
  }, photos);
  await win.waitForFunction(() => document.querySelectorAll('#imgs li').length === 3);
  await win.waitForFunction(() => !document.getElementById('pwrap').hidden);
  // add an image watermark and a tiled text watermark through the app's own flow
  await win.evaluate((f) => window.__addMark('image', { file: f, opacity: 100 }), logo);
  // drag the logo to a custom spot on the first photo (25% across, 40% down)
  await win.waitForFunction(() => document.querySelectorAll('.mbox').length === 2 && !!document.querySelector('.mbox.sel'));
  const mb = await win.locator('.mbox.sel').boundingBox();
  const wrap = await win.locator('#pwrap').boundingBox();
  await win.mouse.move(mb.x + mb.width / 2, mb.y + mb.height / 2);
  await win.mouse.down();
  const src = () => win.evaluate(() => document.getElementById('preview').src);
  const changesFrom = (old) => win.waitForFunction((o) => document.getElementById('preview').src !== o, old, { timeout: 5000 });
  const beforeDrag = await src();
  await win.mouse.move(wrap.x + wrap.width * 0.25, wrap.y + wrap.height * 0.4, { steps: 8 });
  await changesFrom(beforeDrag); // re-rendered while the button is still down
  await win.mouse.up();
  // the preview keeps up while a slider is moving, without waiting for it to stop
  const frames = await win.evaluate(async () => {
    const img = document.getElementById('preview'), slider = document.getElementById('opacity');
    let n = 0;
    const seen = new MutationObserver(() => n++);
    seen.observe(img, { attributes: true, attributeFilter: ['src'] });
    const start = performance.now();
    for (let i = 0; performance.now() - start < 2000; i++) {
      slider.value = 40 + (i % 60); slider.dispatchEvent(new Event('input'));
      await new Promise((r) => setTimeout(r, 30));
    }
    seen.disconnect();
    slider.value = 100; slider.dispatchEvent(new Event('input'));
    return n;
  });
  console.log(`preview frames in 2s of slider movement: ${frames}`);
  if (frames < 4) throw new Error('preview does not update while the slider moves');
  const border = await win.evaluate(() => getComputedStyle(document.querySelector('.mbox.sel')).borderTopStyle);
  if (border !== 'none') throw new Error('watermark outline still drawn: ' + border);
  await win.waitForFunction(() => document.getElementById('resetPhoto').disabled === false);
  await win.waitForTimeout(600);
  const moved = await win.locator('.mbox.sel').boundingBox();
  const wrap2 = await win.locator('#pwrap').boundingBox();
  const cx = (moved.x + moved.width / 2 - wrap2.x) / wrap2.width, cy = (moved.y + moved.height / 2 - wrap2.y) / wrap2.height;
  if (Math.abs(cx - 0.25) > 0.02 || Math.abs(cy - 0.4) > 0.02) throw new Error(`box not at drag target: ${cx.toFixed(3)},${cy.toFixed(3)}`);
  await win.screenshot({ path: process.env.SHOT2 || path.join(dir, 'shot-drag.png') });
  // recolor swatches: one is selected at a time, and picking one changes the preview
  const picked = () => win.evaluate(() => [...document.querySelectorAll('#recolor [aria-pressed="true"]')].map((b) => b.dataset.recolor).join());
  if ((await picked()) !== 'original') throw new Error('logo should start with its own colors: ' + await picked());
  const plainLogo = await src();
  await win.click('#recolor [data-recolor="black"]');
  await changesFrom(plainLogo);
  if ((await picked()) !== 'black') throw new Error('black swatch not selected: ' + await picked());
  await win.click('#recolor [data-recolor="auto"]');
  if ((await picked()) !== 'auto') throw new Error('Auto not selected: ' + await picked());
  await win.screenshot({ path: process.env.SHOT3 || path.join(dir, 'shot-recolor.png') });
  await win.click('#recolor [data-recolor="original"]');
  await win.click('#addText');
  await win.fill('#ttext', 'Sample Studio');
  // the font list is read from the system, and picking another font changes the preview
  const names = await win.locator('#tfont option').allTextContents();
  console.log(`system fonts offered: ${names.length}`);
  await win.waitForTimeout(800);
  const before = await win.evaluate(() => document.getElementById('preview').src);
  const current = await win.locator('#tfont').inputValue();
  let switched = false;
  for (const name of names.filter((n) => n !== current).slice(0, 5)) {
    await win.selectOption('#tfont', name);
    await win.waitForTimeout(800);
    if (await win.evaluate(() => document.getElementById('preview').src) !== before) { switched = true; break; }
  }
  if (!switched) throw new Error('changing the font did not change the preview');
  await win.selectOption('#style', 'tile');
  await win.waitForTimeout(1200);
  await win.screenshot({ path: process.env.SHOT || path.join(dir, 'shot.png') });

  await win.evaluate((o) => { document.getElementById('out').value = o; document.getElementById('out').dispatchEvent(new Event('input')); }, out);
  await win.evaluate(() => window.__refresh());
  await win.click('#export');
  await win.waitForFunction(() => /Done/.test(document.getElementById('ptxt').textContent), null, { timeout: 60000 });
  const files = fs.readdirSync(out).sort();
  if (files.length !== 3) throw new Error('expected 3 outputs, got ' + files);
  for (const f of files) { const m = await sharp(path.join(out, f)).metadata(); if (m.width !== 1600 || m.height !== 1000) throw new Error('size changed ' + f); }
  const white = async (f, x, y) => { const { data, info } = await sharp(path.join(out, f)).raw().toBuffer({ resolveWithObject: true }); const i = (y * info.width + x) * info.channels; return data[i] > 215 && data[i + 1] > 215 && data[i + 2] > 215; };
  if (!(await white('IMG_1_wm.jpg', 400, 400))) throw new Error('IMG_1: logo not at dragged position');
  if (await white('IMG_1_wm.jpg', 1424, 901)) throw new Error('IMG_1: logo still in the corner');
  if (!(await white('IMG_2_wm.jpg', 1424, 901))) throw new Error('IMG_2: logo should stay at the preset corner');
  if (await white('IMG_2_wm.jpg', 400, 400)) throw new Error('IMG_2: drag leaked to another photo');

  // Social mode: View > Social, frame the landscape photos, and set up portraits
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('modeSocial').click());
  await win.waitForSelector('#socialPanel', { state: 'visible' });
  const shot = async (name) => { await win.waitForTimeout(1500); await win.screenshot({ path: path.join(process.env.SHOTDIR || dir, name) }); };
  const ratio = () => win.evaluate(() => { const i = document.getElementById('preview'); return i.naturalWidth / i.naturalHeight; });
  await win.waitForFunction(() => { const i = document.getElementById('preview'); return Math.abs(i.naturalWidth / i.naturalHeight - 0.8) < 0.01; });
  await win.evaluate(() => { document.getElementById('sAdv').open = true; });
  if ((await win.locator('#sStyle').inputValue()) !== 'white') throw new Error('landscape photos should start as Fill, white');
  if (!/Export 3 for Instagram/.test(await win.locator('#export').textContent())) throw new Error('export label');
  await win.selectOption('#sSize', '4x5');
  await shot('social-white.png');
  await win.selectOption('#sStyle', 'print');
  await win.fill('#sCaption', 'First snow, December');
  await shot('social-print.png');
  await win.selectOption('#sStyle', 'blur');
  await shot('social-blur.png');
  // full bleed crops the sides; dragging moves the crop
  await win.selectOption('#sStyle', 'full');
  await shot('social-full.png');
  const pw = await win.locator('#pwrap').boundingBox();
  const beforePan = await src();
  await win.mouse.move(pw.x + pw.width / 2, pw.y + pw.height / 2);
  await win.mouse.down();
  await win.mouse.move(pw.x + pw.width, pw.y + pw.height / 2, { steps: 6 });
  await win.mouse.up();
  await changesFrom(beforePan);
  const focus = await win.evaluate(() => window.__state.focus[window.__state.images[window.__state.current]]);
  if (!focus || focus.x > 0.1) throw new Error('drag did not move the crop to the left edge: ' + JSON.stringify(focus));
  await win.selectOption('#sStyle', 'pano');
  await shot('social-pano.png');
  if (Math.abs((await ratio()) - 1.6) > 0.01) throw new Error('two panorama slides should be shown side by side');
  await win.selectOption('#sStyle', 'white');
  await win.click('#sLandscape');
  await win.click('#export');
  await win.waitForFunction(() => /Done. 3 saved, 0 failed/.test(document.getElementById('ptxt').textContent), null, { timeout: 60000 });
  const posts = fs.readdirSync(out).filter((f) => f.endsWith('_ig.jpg')).sort();
  if (posts.length !== 3) throw new Error('expected 3 posts, got ' + posts);
  for (const f of posts) { const m = await sharp(path.join(out, f)).metadata(); if (m.width !== 1080 || m.height !== 1350 || m.exif) throw new Error('bad post ' + f); }
  if (!(await white(posts[0], 540, 40))) throw new Error('white fill missing above the landscape photo');
  // one photo can have its own style; the others keep the shared one
  await win.click('#imgs li[data-i="1"]');
  await win.waitForFunction(() => !document.getElementById('sOwn').disabled && window.__state.current === 1);
  await win.waitForTimeout(800);
  await win.check('#sOwn');
  await win.selectOption('#sStyle', 'black');
  if ((await win.locator('#imgs li[data-i="1"] .dot').count()) !== 1) throw new Error('no dot on the photo with its own settings');
  await win.click('#imgs li[data-i="0"]');
  await win.waitForFunction(() => !document.getElementById('sOwn').checked && document.getElementById('sStyle').value === 'white');
  await win.click('#imgs li[data-i="1"]');
  await win.waitForFunction(() => document.getElementById('sOwn').checked && document.getElementById('sStyle').value === 'black');
  await win.uncheck('#sOwn');
  await win.waitForFunction(() => document.getElementById('sStyle').value === 'white');
  // exporting again asks first: Cancel writes nothing, Keep both adds numbered copies
  const answer = (n) => app.evaluate(({ dialog }, r) => { dialog.showMessageBox = async () => ({ response: r }); }, n);
  const count = () => fs.readdirSync(out).length, had = count();
  await answer(2);
  await win.click('#export');
  await win.waitForFunction(() => document.getElementById('ptxt').textContent === 'Export canceled');
  if (count() !== had) throw new Error('canceled export wrote files');
  await answer(1);
  await win.click('#export');
  await win.waitForFunction(() => /Done. 3 saved/.test(document.getElementById('ptxt').textContent), null, { timeout: 60000 });
  if (count() !== had + 3) throw new Error('keep both: ' + fs.readdirSync(out));
  // the settings and mode come back after a restart
  await win.waitForTimeout(600);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'ud', 'state.json'), 'utf8'));
  if (saved.mode !== 'social' || saved.social.size.instagram !== '4x5' || saved.social.landscape.caption !== 'First snow, December') throw new Error('social settings not saved: ' + JSON.stringify(saved.social));
  await win.click('#modeWatermark');
  await win.waitForFunction(() => document.querySelectorAll('.mbox').length > 0 && getComputedStyle(document.getElementById('boxes')).display !== 'none');
  if (errs.length) throw new Error('page errors: ' + errs);
  await app.close();
  console.log('SMOKE OK', files.join(','));
})().catch((e) => { console.error('SMOKE FAIL', e); process.exit(1); });
