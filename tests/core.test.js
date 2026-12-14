'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const { tmp, makePhoto, makeLogo } = require('./helpers');
const { readJpegInfo } = require('../src/core/jpegInfo');
const { newWatermark, normalizeWatermark, adviceFor, STYLES } = require('../src/core/config');
const { placeMark, applyOpacity } = require('../src/core/watermark');
const { exportOne, exportBatch, collectImages, renderPreview } = require('../src/core/render');

test('JPEG quality estimator tracks encoder quality and subsampling', async () => {
  const photo = await makePhoto();
  for (const q of [60, 75, 85, 92, 97]) {
    const buf = await photo.clone().jpeg({ quality: q, chromaSubsampling: q > 90 ? '4:4:4' : '4:2:0' }).toBuffer();
    const info = readJpegInfo(buf);
    assert.ok(Math.abs(info.quality - q) <= 2, `q${q} estimated ${info.quality}`);
    assert.strictEqual(info.subsampling, q > 90 ? '4:4:4' : '4:2:0');
  }
});

test('placeMark anchors with margin and offset (percent of width)', () => {
  const w = normalizeWatermark({ position: 8, margin: 5, offsetX: 0, offsetY: 0 });
  assert.deepStrictEqual(placeMark(w, 100, 50, 1000, 800), { left: 1000 - 100 - 50, top: 800 - 50 - 50 });
  const c = normalizeWatermark({ position: 4, margin: 0 });
  assert.deepStrictEqual(placeMark(c, 100, 50, 1000, 800), { left: 450, top: 375 });
  const tl = normalizeWatermark({ position: 0, margin: 2, offsetX: 1, offsetY: -1 });
  assert.deepStrictEqual(placeMark(tl, 100, 50, 1000, 800), { left: 30, top: 10 });
});

test('opacity scales alpha', () => {
  const d = Buffer.from([1, 2, 3, 200, 1, 2, 3, 100]);
  applyOpacity(d, 50);
  assert.deepStrictEqual([d[3], d[7]], [100, 50]);
});

test('normalizeWatermark clamps bad input; advice flags weak settings', () => {
  const w = normalizeWatermark({ opacity: 500, scale: -5, position: 99, color: 'red' });
  assert.strictEqual(w.opacity, 100); assert.strictEqual(w.scale, 1); assert.strictEqual(w.position, 8); assert.strictEqual(w.color, '#ffffff');
  assert.ok(adviceFor(normalizeWatermark({ ...STYLES.corner, opacity: 10 })).length);
  assert.deepStrictEqual(adviceFor(normalizeWatermark(newWatermark('image'))), []);
});

test('image watermark lands in the corner with recolor and opacity; dimensions preserved', async () => {
  const dir = tmp();
  const src = path.join(dir, 'a.jpg');
  await (await makePhoto(1200, 800)).jpeg({ quality: 90 }).toFile(src);
  const logo = await makeLogo(path.join(dir, 'logo.png'));
  const wm = newWatermark('image', { file: logo, scale: 20, margin: 5, opacity: 100, recolor: { enabled: true, color: '#00ff00' } });
  const r = await exportOne(src, [wm], { outDir: path.join(dir, 'out'), suffix: '_wm' });
  const meta = await sharp(r.output).metadata();
  assert.strictEqual(meta.width, 1200); assert.strictEqual(meta.height, 800);
  // mark is 240px wide, 96 tall, 60px margin: bottom-right block
  const { data } = await sharp(r.output).raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => { const i = (y * 1200 + x) * 3; return [data[i], data[i + 1], data[i + 2]]; };
  const [pr, pg, pb] = px(1200 - 60 - 120, 800 - 60 - 48);
  assert.ok(pg > 200 && pr < 60 && pb < 60, `expected green, got ${[pr, pg, pb]}`);
  const [qr] = px(100, 100);
  assert.ok(qr < 120, 'top-left untouched');
  assert.match(r.encoder, /^JPEG q9[0-2]/);
});

test('export matches source quality, strips nothing important (EXIF + orientation)', async () => {
  const dir = tmp();
  const src = path.join(dir, 'b.jpg');
  await (await makePhoto(800, 1200)).withExif({ IFD0: { Copyright: 'Test Owner' } }).jpeg({ quality: 90 }).toFile(src);
  const logo = await makeLogo(path.join(dir, 'l.png'));
  const r = await exportOne(src, [newWatermark('image', { file: logo })], { outDir: dir, suffix: '_out' });
  const info = readJpegInfo(fs.readFileSync(r.output));
  assert.ok(Math.abs(info.quality - 90) <= 2, `quality ${info.quality}`);
  const meta = await sharp(r.output).metadata();
  assert.ok(meta.exif, 'EXIF kept');
  assert.ok(!meta.orientation || meta.orientation === 1);
});

test('EXIF orientation is applied so the watermark sits in the visual corner', async () => {
  const dir = tmp();
  const src = path.join(dir, 'rot.jpg');
  // stored 1200x800 landscape with orientation 6 => displays 800x1200
  await (await makePhoto(1200, 800)).jpeg({ quality: 90 }).withMetadata({ orientation: 6 }).toFile(src);
  const logo = await makeLogo(path.join(dir, 'l.png'));
  const r = await exportOne(src, [newWatermark('image', { file: logo, opacity: 100, scale: 20, margin: 5 })], { outDir: dir, suffix: '_r' });
  const meta = await sharp(r.output).metadata();
  assert.strictEqual(meta.width, 800); assert.strictEqual(meta.height, 1200);
  assert.ok(!meta.orientation || meta.orientation === 1, `orientation ${meta.orientation}`);
});

test('text watermark renders, auto-contrast picks readable color', async () => {
  const dir = tmp();
  const src = path.join(dir, 'dark.png');
  await sharp({ create: { width: 1000, height: 600, channels: 3, background: '#101010' } }).png().toFile(src);
  const wm = newWatermark('text', { text: 'Hello', font: 'sans-serif', autoContrast: true, opacity: 100, shadow: false, scale: 30, bold: true });
  const r = await exportOne(src, [wm], { outDir: dir, suffix: '_t' });
  const { data, info } = await sharp(r.output).raw().toBuffer({ resolveWithObject: true });
  let bright = 0;
  for (let i = 0; i < data.length; i += info.channels) if (data[i] > 200) bright++;
  assert.ok(bright > 200, `white text pixels: ${bright}`);
  assert.match(r.encoder, /PNG/);
});

test('tiling covers the photo and rotation keeps layers in bounds', async () => {
  const dir = tmp();
  const src = path.join(dir, 't.webp');
  await sharp({ create: { width: 900, height: 600, channels: 3, background: '#808080' } }).webp({ quality: 90 }).toFile(src);
  const logo = await makeLogo(path.join(dir, 'l.png'), 100, 40, '#ffffff');
  const wm = newWatermark('image', { ...STYLES.tile, file: logo, opacity: 100 });
  const r = await exportOne(src, [wm], { outDir: dir, suffix: '_tile' });
  const { data, info } = await sharp(r.output).raw().toBuffer({ resolveWithObject: true });
  const quad = (qx, qy) => { let n = 0; for (let y = qy * 300; y < qy * 300 + 300; y += 3) for (let x = qx * 300; x < qx * 300 + 300; x += 3) if (data[(y * info.width + x) * info.channels] > 200) n++; return n; };
  for (const [x, y] of [[0, 0], [2, 0], [1, 1], [0, 1], [2, 1]]) assert.ok(quad(x, y) > 0, `tile coverage at ${x},${y}`);
});

test('batch: collects folders, reports per-file errors, never overwrites originals', async () => {
  const dir = tmp();
  const photo = await makePhoto(400, 300);
  await photo.clone().jpeg().toFile(path.join(dir, '1.jpg'));
  await photo.clone().png().toFile(path.join(dir, '2.png'));
  fs.writeFileSync(path.join(dir, 'bad.jpg'), 'not an image');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  const files = await collectImages([dir]);
  assert.strictEqual(files.length, 3);
  const logo = await makeLogo(path.join(dir, 'logo.png.tmp'), 50, 20);
  fs.renameSync(logo, path.join(dir, 'logo-file'));
  const wm = newWatermark('image', { file: path.join(dir, 'logo-file') });
  const prog = [];
  const res = await exportBatch(files, [wm], { outDir: dir, suffix: '' }, (p) => prog.push(p.done));
  assert.strictEqual(res.filter((r) => r.ok).length, 2);
  assert.strictEqual(res.filter((r) => !r.ok).length, 1);
  assert.deepStrictEqual(prog.sort(), [1, 2, 3]);
  assert.ok(res.filter((r) => r.ok).every((r) => /_wm\./.test(r.output)), 'empty suffix falls back to _wm');
});

test('preview returns a downscaled JPEG data URL', async () => {
  const dir = tmp();
  const src = path.join(dir, 'p.jpg');
  await (await makePhoto(3000, 2000)).jpeg().toFile(src);
  const p = await renderPreview(src, [], 800);
  assert.strictEqual(p.width, 800);
  assert.ok(p.dataUrl.startsWith('data:image/jpeg;base64,'));
});

test('low-quality sources are re-saved at the minimum floor, not lower', async () => {
  const dir = tmp();
  const src = path.join(dir, 'low.jpg');
  await (await makePhoto(600, 400)).jpeg({ quality: 60 }).toFile(src);
  const r = await exportOne(src, [], { outDir: dir, suffix: '_f', minJpegQuality: 85 });
  assert.ok(readJpegInfo(fs.readFileSync(r.output)).quality >= 84);
});
