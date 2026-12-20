'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const { tmp, makePhoto, makeLogo } = require('./helpers');
const cfg = require('../src/core/socialConfig');
const { newWatermark } = require('../src/core/config');
const { loadBase } = require('../src/core/render');
const { renderSocialPreview, exportSocialOne, exportSocialBatch, existingPosts, formatExif } = require('../src/core/social');

const { STYLES, PLATFORMS, computeLayout, styleDefaults, normalizeSocial, gridCrop } = cfg;
const group = (style, extra = {}) => ({ ...normalizeSocial({ portrait: styleDefaults(style, 'portrait') }).portrait, ...extra });
const SOURCES = [{ width: 4000, height: 6000 }, { width: 6000, height: 4000 }, { width: 3000, height: 3000 }];

async function solid(file, w, h, color = '#cc2200') {
  await sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg({ quality: 95 }).toFile(file);
  return file;
}
async function pixel(file, x, y) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
}
const near = (a, b, tol = 8) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

test('every style keeps the photo inside the canvas and the crop inside the source, at every size', () => {
  for (const platform of Object.values(PLATFORMS)) {
    for (const canvas of platform.sizes) {
      for (const style of Object.keys(STYLES)) {
        for (const src of SOURCES) {
          for (const g of ['portrait', 'landscape']) {
            const settings = { ...group(style), ...styleDefaults(style, g), border: STYLES[style].border === null ? 0 : 15 };
            const l = computeLayout(src, canvas, settings, { x: 1, y: 1 });
            const what = `${style} ${canvas.id} ${src.width}x${src.height}`;
            assert.strictEqual(l.width, canvas.w * l.slides, what);
            assert.strictEqual(l.height, canvas.h, what);
            assert.ok(l.photo.left >= 0 && l.photo.top >= 0 && l.photo.width > 0 && l.photo.height > 0, what);
            assert.ok(l.photo.left + l.photo.width <= l.width && l.photo.top + l.photo.height <= l.height, what);
            assert.ok(l.crop.x >= 0 && l.crop.y >= 0 && l.crop.x + l.crop.w <= 1 + 1e-9 && l.crop.y + l.crop.h <= 1 + 1e-9, what);
            // the photo is never stretched
            const shown = (l.crop.w * src.width) / (l.crop.h * src.height), slot = l.photo.width / l.photo.height;
            assert.ok(Math.abs(shown / slot - 1) < 0.01, `${what}: ${shown} into ${slot}`);
          }
        }
      }
    }
  }
});

test('borders, whole-photo fill, crop focus and upscaling', () => {
  const canvas = { w: 1080, h: 1350 };
  const thin = computeLayout(SOURCES[0], canvas, group('thin'));
  assert.deepStrictEqual(thin.photo, { left: 32, top: 32, width: 1016, height: 1286 });
  const fill = computeLayout(SOURCES[1], canvas, { ...group('white'), ...styleDefaults('white', 'landscape') });
  assert.deepStrictEqual(fill.photo, { left: 0, top: 315, width: 1080, height: 720 });
  assert.deepStrictEqual(fill.crop, { x: 0, y: 0, w: 1, h: 1 });
  assert.strictEqual(computeLayout(SOURCES[1], canvas, group('full'), { x: 0, y: 0 }).crop.x, 0);
  const right = computeLayout(SOURCES[1], canvas, group('full'), { x: 1, y: 0.5 });
  assert.ok(Math.abs(right.crop.x + right.crop.w - 1) < 1e-9);
  assert.ok(computeLayout({ width: 500, height: 750 }, canvas, group('full')).upscale > 2);
  assert.ok(thin.upscale < 1);
});

test('wide sizes keep the frame in proportion', () => {
  const wide = { w: 1080, h: 566 }, photo = { width: 2048, height: 1638 };
  const l = computeLayout(photo, wide, { ...group('mat'), ...styleDefaults('mat', 'landscape') });
  assert.strictEqual(l.border, 53);
  assert.ok(l.photo.height > wide.h * 0.7, `photo is only ${l.photo.height} of ${wide.h} high`);
});

test('profile grid crop and safe settings', () => {
  assert.ok(Math.abs(gridCrop({ w: 1080, h: 1350 }).x * 1080 - 34) < 1);
  assert.deepStrictEqual(gridCrop({ w: 1080, h: 1440 }), { x: 0, y: 0 });
  const s = normalizeSocial({ platform: 'myspace', size: { facebook: 'nope' }, portrait: { style: 'x', border: 99, color: 'red', slides: 9 } });
  assert.strictEqual(s.platform, 'instagram');
  assert.strictEqual(s.size.facebook, '4x5');
  assert.deepStrictEqual([s.portrait.style, s.portrait.border, s.portrait.slides, s.portrait.color], ['thin', 15, 3, '#6d4c5e']);
  assert.strictEqual(s.landscape.style, 'white');
});

test('export has the platform size, the border and fill colors, and leaves the original alone', async () => {
  const dir = tmp();
  const tall = await solid(path.join(dir, 'tall.jpg'), 1600, 2400);
  const wide = await solid(path.join(dir, 'wide.jpg'), 2400, 1600);
  const before = fs.readFileSync(tall);
  const social = { size: { instagram: '4x5' }, portrait: styleDefaults('wide', 'portrait'), landscape: styleDefaults('white', 'landscape') };
  const res = await exportSocialBatch([tall, wide], [], { social, outDir: path.join(dir, 'out') });
  assert.deepStrictEqual(res.map((r) => r.ok), [true, true]);
  const t = path.join(dir, 'out', 'tall_ig.jpg'), w = path.join(dir, 'out', 'wide_ig.jpg');
  for (const f of [t, w]) {
    const m = await sharp(f).metadata();
    assert.deepStrictEqual([m.width, m.height, m.format], [1080, 1350, 'jpeg']);
  }
  assert.ok(near(await pixel(t, 20, 20), [0, 0, 0]), 'black border');
  assert.ok(near(await pixel(t, 540, 675), [204, 34, 0]), 'photo');
  assert.ok(near(await pixel(w, 540, 100), [255, 255, 255]), 'white fill');
  assert.ok(near(await pixel(w, 5, 675), [204, 34, 0]), 'landscape uses the full width');
  assert.deepStrictEqual(fs.readFileSync(tall), before);
});

test('every style exports for both orientations, and captions are drawn', async () => {
  const dir = tmp();
  const src = path.join(dir, 'a.jpg');
  await (await makePhoto(1800, 1200)).jpeg({ quality: 90 }).withExif({ IFD0: { Make: 'Canon', Model: 'Canon EOS R6' } }).toFile(src);
  for (const style of Object.keys(STYLES)) {
    const g = { ...styleDefaults(style, 'landscape'), title: 'Title', caption: 'Caption', credit: 'Me', slides: 3 };
    const res = await exportSocialOne(src, [], { social: { platform: 'facebook', landscape: g }, outDir: path.join(dir, style) });
    assert.strictEqual(res.outputs.length, style === 'pano' ? 3 : 1, style);
    for (const f of res.outputs) {
      const m = await sharp(f).metadata();
      assert.deepStrictEqual([m.width, m.height], [1638, 2048], style);
      assert.strictEqual(m.exif, undefined, `${style} keeps no EXIF`);
      assert.ok(m.icc, `${style} has a color profile`);
    }
  }
  // the caption changes the band under the photo
  const band = async (caption) => {
    const g = { ...styleDefaults('print', 'landscape'), caption };
    const r = await exportSocialOne(src, [], { social: { size: { instagram: '3x4' }, landscape: g }, outDir: path.join(dir, `cap${caption.length}`) });
    return sharp(r.output).extract({ left: 0, top: 1200, width: 1080, height: 200 }).raw().toBuffer();
  };
  assert.ok(!(await band('')).equals(await band('first snow')));
});

test('panorama slides join into one continuous photo', async () => {
  const dir = tmp();
  const src = path.join(dir, 'p.png');
  await (await makePhoto(3000, 1000)).png().toFile(src);
  const g = { ...styleDefaults('pano', 'landscape'), slides: 2 };
  const res = await exportSocialOne(src, [], { social: { size: { instagram: '4x5' }, landscape: g }, outDir: path.join(dir, 'out') });
  assert.deepStrictEqual(res.outputs.map((f) => path.basename(f)), ['p_ig_1of2.jpg', 'p_ig_2of2.jpg']);
  const left = await pixel(res.outputs[0], 1079, 600), right = await pixel(res.outputs[1], 0, 600);
  // red and green are smooth gradients in the test photo (blue is noise)
  assert.ok(near(left.slice(0, 2), right.slice(0, 2)), `${left} | ${right}`);
});

test('watermarks go on the photo or on the frame, and can be turned off', async () => {
  const dir = tmp();
  const src = await solid(path.join(dir, 'w.jpg'), 2400, 1600, '#000000');
  const logo = await makeLogo(path.join(dir, 'logo.png'), 300, 120, '#00ff00');
  const marks = [newWatermark('image', { file: logo, scale: 20, margin: 3, opacity: 100 })];
  const run = async (name, social) => (await exportSocialOne(src, marks, {
    social: { size: { instagram: '4x5' }, landscape: styleDefaults('black', 'landscape'), ...social }, outDir: path.join(dir, name),
  })).output;
  const onPhoto = await run('photo', {}); // photo spans y 315..1035
  assert.ok(near(await pixel(onPhoto, 940, 970), [0, 255, 0], 30), 'corner of the photo');
  const onFrame = await run('frame', { wmPlace: 'frame' });
  assert.ok(near(await pixel(onFrame, 940, 1275), [0, 255, 0], 30), 'corner of the frame');
  const off = await run('off', { watermarks: false });
  assert.ok(near(await pixel(off, 940, 970), [0, 0, 0]));
});

test('a wide-gamut source is converted to sRGB', async () => {
  const dir = tmp();
  const src = path.join(dir, 'p3.jpg');
  await sharp({ create: { width: 800, height: 1000, channels: 3, background: '#c83232' } })
    .withIccProfile('p3').jpeg({ quality: 98, chromaSubsampling: '4:4:4' }).toFile(src);
  const stored = await sharp(src).keepIccProfile().raw().toBuffer();
  const r = await exportSocialOne(src, [], { social: { size: { instagram: '4x5' }, portrait: styleDefaults('full', 'portrait') }, outDir: path.join(dir, 'o') });
  const out = await pixel(r.output, 540, 675);
  assert.ok(near(out, [200, 50, 50], 4), `sRGB red restored, got ${out} (stored in P3 as ${[...stored.subarray(0, 3)]})`);
  const base = await loadBase(src);
  assert.ok(near([...base.data.subarray(0, 3)], [200, 50, 50], 4), 'decoded pixels are sRGB');
});

test('preview matches the export shape and reports a small photo', async () => {
  const dir = tmp();
  const src = await solid(path.join(dir, 's.jpg'), 600, 900);
  const p = await renderSocialPreview(src, {}, []);
  assert.ok(p.dataUrl.startsWith('data:image/jpeg;base64,'));
  assert.strictEqual(p.group, 'portrait');
  assert.ok(Math.abs(p.width / p.height - 1080 / 1350) < 0.005);
  assert.strictEqual(p.layout.width, 1080);
  assert.match(p.warnings[0], /enlarged/);
});

test('existing posts are reported, kept when asked, and same-named photos do not collide', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'x')); fs.mkdirSync(path.join(dir, 'y'));
  const files = [await solid(path.join(dir, 'x', 'a.jpg'), 600, 900), await solid(path.join(dir, 'y', 'a.jpg'), 600, 900)];
  const opts = { social: {}, outDir: path.join(dir, 'out') };
  const names = () => fs.readdirSync(opts.outDir).sort();
  assert.deepStrictEqual(await existingPosts(files.slice(0, 1), opts), []);
  await exportSocialBatch(files, [], opts);
  assert.deepStrictEqual(names(), ['a_ig (2).jpg', 'a_ig.jpg']);
  assert.strictEqual((await existingPosts(files.slice(0, 1), opts)).length, 1);
  await exportSocialBatch(files.slice(0, 1), [], opts); // replace
  assert.strictEqual(names().length, 2);
  await exportSocialBatch(files.slice(0, 1), [], { ...opts, keepBoth: true });
  assert.deepStrictEqual(names(), ['a_ig (2).jpg', 'a_ig (3).jpg', 'a_ig.jpg']);
});

test("one photo can have its own settings", async () => {
  const dir = tmp();
  const files = [await solid(path.join(dir, 'a.jpg'), 2400, 1600), await solid(path.join(dir, 'b.jpg'), 2400, 1600)];
  const opts = {
    social: { size: { instagram: '4x5' }, landscape: styleDefaults('white', 'landscape') },
    photoStyles: { [files[1]]: styleDefaults('black', 'landscape') }, outDir: path.join(dir, 'out'),
  };
  await exportSocialBatch(files, [], opts);
  assert.ok(near(await pixel(path.join(opts.outDir, 'a_ig.jpg'), 540, 50), [255, 255, 255]));
  assert.ok(near(await pixel(path.join(opts.outDir, 'b_ig.jpg'), 540, 50), [0, 0, 0]));
});

test('camera details are formatted and missing ones are left out', () => {
  assert.deepStrictEqual(
    formatExif({ Make: 'SONY', Model: 'ILCE-7M4', LensModel: 'FE 35mm F1.8', FocalLength: 35, FNumber: 2.8, ExposureTime: 0.002, ISO: 200 }),
    { camera: 'Sony ILCE-7M4', lens: 'FE 35mm F1.8', exposure: '35mm  f/2.8  1/500s  ISO 200' },
  );
  assert.strictEqual(formatExif({ Make: 'Canon', Model: 'Canon EOS R6' }).camera, 'Canon EOS R6');
  assert.deepStrictEqual(formatExif(undefined), { camera: '', lens: '', exposure: '' });
});
