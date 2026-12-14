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

  await win.evaluate(async (d) => window.__add(await window.api.collect([d])), photos);
  await win.waitForFunction(() => !document.getElementById('preview').hidden);
  // add an image watermark and a tiled text watermark through the app's own flow
  await win.evaluate((f) => window.__addMark('image', { file: f }), logo);
  await win.click('#addText');
  await win.fill('#ttext', 'Sample Studio');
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
  if (errs.length) throw new Error('page errors: ' + errs);
  await app.close();
  console.log('SMOKE OK', files.join(','));
})().catch((e) => { console.error('SMOKE FAIL', e); process.exit(1); });
