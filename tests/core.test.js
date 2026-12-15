'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const { tmp, makePhoto, makeLogo } = require('./helpers');
const { readJpegInfo } = require('../src/core/jpegInfo');
const { newWatermark, normalizeWatermark, adviceFor, resolveForFile, STYLES } = require('../src/core/config');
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

test('auto recolor turns a logo white on dark photos and black on light ones, tiled or not', async () => {
  const dir = tmp();
  const logo = await makeLogo(path.join(dir, 'logo.png'), 100, 40, '#ff0000');
  const wm = newWatermark('image', { file: logo, scale: 20, margin: 5, opacity: 100, recolor: { enabled: true, color: '#00ff00', auto: true } });
  assert.strictEqual(normalizeWatermark(wm).recolor.auto, true);
  for (const [shade, expected] of [['#101010', 255], ['#f0f0f0', 0]]) {
    for (const tiled of [false, true]) {
      const src = path.join(dir, `${expected}-${tiled}.png`);
      await sharp({ create: { width: 1000, height: 600, channels: 3, background: shade } }).png().toFile(src);
      const mark = tiled ? { ...wm, tile: { enabled: true, gap: 10 } } : wm;
      const r = await exportOne(src, [mark], { outDir: dir, suffix: '_a' });
      const { data, info } = await sharp(r.output).raw().toBuffer({ resolveWithObject: true });
      let hits = 0;
      for (let i = 0; i < data.length; i += info.channels) if (data[i] === expected && data[i + 1] === expected && data[i + 2] === expected) hits++;
      assert.ok(hits > 1000, `${shade} tiled=${tiled}: ${hits} pixels of ${expected}`);
    }
  }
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

test('tiled text with auto contrast is white on a dark photo', async () => {
  const dir = tmp();
  const src = path.join(dir, 'dark.png');
  await sharp({ create: { width: 900, height: 600, channels: 3, background: '#101010' } }).png().toFile(src);
  const wm = newWatermark('text', { ...STYLES.tile, text: 'Hello', font: 'sans-serif', autoContrast: true, opacity: 100, shadow: false, bold: true });
  const r = await exportOne(src, [wm], { outDir: dir, suffix: '_t' });
  const { data, info } = await sharp(r.output).raw().toBuffer({ resolveWithObject: true });
  let bright = 0;
  for (let i = 0; i < data.length; i += info.channels) if (data[i] > 200) bright++;
  assert.ok(bright > 1000, `white text pixels: ${bright}`);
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
  const p = await renderPreview(src, [], null, 800);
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

test('custom position centers the mark and is clamped inside the photo', () => {
  const at = (x, y) => placeMark(normalizeWatermark({ custom: { x, y } }), 100, 50, 1000, 800);
  assert.deepStrictEqual(at(0.5, 0.5), { left: 450, top: 375 });
  assert.deepStrictEqual(at(0, 0), { left: 0, top: 0 });           // left/top edge
  assert.deepStrictEqual(at(1, 1), { left: 900, top: 750 });       // right/bottom edge
  assert.deepStrictEqual(at(0.01, 0.99), { left: 0, top: 750 });   // would cross two edges
  assert.deepStrictEqual(placeMark(normalizeWatermark({ custom: { x: 0.5, y: 0.5 } }), 2000, 50, 1000, 800), { left: 0, top: 375 }); // wider than photo
});

test('normalizeWatermark clamps custom coordinates and drops bad ones', () => {
  assert.deepStrictEqual(normalizeWatermark({ custom: { x: 3, y: -1 } }).custom, { x: 1, y: 0 });
  assert.strictEqual(normalizeWatermark({ custom: { x: 'a', y: 0.5 } }).custom, null);
  assert.strictEqual(normalizeWatermark({}).custom, null);
});

test('resolveForFile: per-photo override beats the watermark default; false forces the preset', () => {
  const a = { id: 'a', custom: { x: 0.2, y: 0.2 } };
  const b = { id: 'b', custom: null };
  const ov = { '/p/1.jpg': { a: { x: 0.9, y: 0.9 }, b: { x: 0.1, y: 0.1 } }, '/p/2.jpg': { a: false } };
  assert.deepStrictEqual(resolveForFile([a, b], ov, '/p/1.jpg').map((w) => w.custom), [{ x: 0.9, y: 0.9 }, { x: 0.1, y: 0.1 }]);
  assert.deepStrictEqual(resolveForFile([a, b], ov, '/p/2.jpg').map((w) => w.custom), [null, null]);
  assert.deepStrictEqual(resolveForFile([a, b], ov, '/p/3.jpg').map((w) => w.custom), [a.custom, null]);
  assert.deepStrictEqual(resolveForFile([a], null, '/x').map((w) => w.custom), [a.custom]);
});

test('export honors a dragged position; preview boxes match; tiled marks have no box', async () => {
  const dir = tmp();
  const src = path.join(dir, 'drag.jpg');
  await sharp({ create: { width: 1000, height: 600, channels: 3, background: '#000000' } }).jpeg({ quality: 95 }).toFile(src);
  const logo = await makeLogo(path.join(dir, 'l.png'), 200, 100, '#ffffff');
  const wm = newWatermark('image', { file: logo, scale: 20, opacity: 100 });
  const overrides = { [src]: { [wm.id]: { x: 0.25, y: 0.4 } } };

  const r = await exportOne(src, [wm], { outDir: dir, suffix: '_d', overrides });
  const { data, info } = await sharp(r.output).raw().toBuffer({ resolveWithObject: true });
  const lum = (x, y) => data[(y * info.width + x) * info.channels];
  assert.ok(lum(250, 240) > 200, 'mark centered at 25%/40%');
  assert.ok(lum(900, 560) < 60, 'old corner position is empty');

  const p = await renderPreview(src, [wm], overrides, 500);
  assert.strictEqual(p.boxes.length, 1);
  const b = p.boxes[0];
  assert.strictEqual(b.id, wm.id);
  assert.ok(Math.abs(b.x + b.w / 2 - 0.25) < 0.01 && Math.abs(b.y + b.h / 2 - 0.4) < 0.01, JSON.stringify(b));

  const tiled = await renderPreview(src, [{ ...wm, tile: { enabled: true, gap: 10 } }], null, 500);
  assert.strictEqual(tiled.boxes.length, 0);
});

test('usableFonts drops families the engine cannot draw', async () => {
  const { usableFonts } = require('../src/core/watermark');
  assert.deepStrictEqual(await usableFonts(['No Such Family 123', "Nor This'n"]), []);
});

test('many different text marks can be drawn at once without crashing', async () => {
  const { renderText } = require('../src/core/watermark');
  const jobs = Array.from({ length: 60 }, (_, i) => renderText(newWatermark('text', { text: `Mark ${i}` }), 200, '#ffffff'));
  assert.strictEqual((await Promise.all(jobs)).length, 60);
});
