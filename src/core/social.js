'use strict';
// Draws Social mode posts: the photo framed for a platform, with watermarks and captions.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { buildLayers, drawString } = require('./watermark');
const { resolveForFile } = require('./config');
const { PLATFORMS, FILLS, STYLES, normalizeSocial, canvasFor, groupFor, settingsFor, computeLayout, gridCrop } = require('./socialConfig');
const { loadBase, previewBase, outputPath, claimPath, exportBatch } = require('./render');

const PREVIEW_MAX = 1100; // longest side of one slide in the preview
const PREVIEW_SOURCE = 2200; // width the photo is decoded at for previews

const fromRaw = (img) => sharp(img.data, { raw: { width: img.width, height: img.height, channels: img.channels } });
async function toRaw(pipe) {
  const { data, info } = await pipe.raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}
const layer = (img, left, top) => ({ input: img.data, raw: { width: img.width, height: img.height, channels: img.channels }, left, top });

/** The part of the source given by crop fractions, resized to width x height. */
function cut(base, crop, width, height) {
  const w = Math.min(base.width, Math.max(1, Math.round(crop.w * base.width)));
  const h = Math.min(base.height, Math.max(1, Math.round(crop.h * base.height)));
  const left = Math.min(base.width - w, Math.max(0, Math.round(crop.x * base.width)));
  const top = Math.min(base.height - h, Math.max(0, Math.round(crop.y * base.height)));
  return fromRaw(base).extract({ left, top, width: w, height: h }).resize(width, height, { fit: 'fill' });
}

const hexToRgb = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });

/** The photo's most common color. */
async function photoColor(base) {
  const small = await toRaw(fromRaw(base).resize(64, 64, { fit: 'inside' }).removeAlpha());
  const { r, g, b } = (await fromRaw(small).stats()).dominant;
  return { r, g, b };
}

/** The photo covering the whole canvas, blurred and darkened. */
async function blurred(base, width, height) {
  const own = base.width / base.height, slot = width / height;
  const w = own > slot ? slot / own : 1, h = own > slot ? 1 : own / slot;
  // Blurring a small copy and enlarging it looks the same and is much faster.
  const sw = Math.max(16, Math.round(width / 6)), sh = Math.max(16, Math.round(height / 6));
  const small = await toRaw(cut(base, { x: (1 - w) / 2, y: (1 - h) / 2, w, h }, sw, sh).blur(Math.max(1, sw / 30)).linear([0.75, 0.75, 0.75, 1], [0, 0, 0, 0]));
  return toRaw(fromRaw(small).resize(width, height, { fit: 'fill' }));
}

async function background(base, group, width, height) {
  if (group.fill === 'blur') return { image: await blurred(base, width, height), light: false };
  const rgb = group.fill === 'photo' ? await photoColor(base) : hexToRgb(group.fill === 'custom' ? group.color : FILLS[group.fill]);
  const image = await toRaw(sharp({ create: { width, height, channels: 4, background: { ...rgb, alpha: 1 } } }));
  return { image, light: (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255 > 0.55 };
}

/* ---------- camera details ---------- */

/** Turns EXIF tags into the lines of the info strip. Missing values are left out. */
function formatExif(tags) {
  const t = tags || {};
  const make = String(t.Make || '').trim().split(/\s+/)[0];
  let camera = String(t.Model || '').trim();
  if (camera && make && !camera.toLowerCase().startsWith(make.toLowerCase())) camera = `${make[0]}${make.slice(1).toLowerCase()} ${camera}`;
  const shutter = t.ExposureTime ? (t.ExposureTime < 1 ? `1/${Math.round(1 / t.ExposureTime)}s` : `${+t.ExposureTime.toFixed(1)}s`) : '';
  const exposure = [
    t.FocalLength ? `${Math.round(t.FocalLength)}mm` : '',
    t.FNumber ? `f/${+t.FNumber.toFixed(1)}` : '',
    shutter,
    t.ISO ? `ISO ${t.ISO}` : '',
  ].filter(Boolean).join('  ');
  return { camera, lens: String(t.LensModel || '').trim(), exposure };
}

async function readExif(file) {
  try {
    const exifr = require('exifr');
    // Given a path, exifr leaves the file open, so it gets the bytes instead.
    return formatExif(await exifr.parse(await fs.promises.readFile(file), ['Make', 'Model', 'LensModel', 'FocalLength', 'FNumber', 'ExposureTime', 'ISO']));
  } catch { return formatExif(null); } // no EXIF, or a format the reader does not know
}

/* ---------- captions ---------- */

/** One line of text `px` high (font size), shrunk if wider than maxW. */
async function textLine(text, { font, color, px, maxW, italic = false, bold = false }) {
  if (!String(text).trim()) return null;
  const drawn = await drawString({ text, font, bold, italic, shadow: false }, color);
  const scale = Math.min(px / 200, maxW / drawn.info.width);
  const width = Math.max(1, Math.round(drawn.info.width * scale));
  return toRaw(sharp(drawn.data, { raw: { width: drawn.info.width, height: drawn.info.height, channels: 4 } }).resize({ width }));
}

async function captions(file, group, layout, light) {
  const style = STYLES[group.style];
  if (!style.text) return [];
  const { width: W, height: H, border, bottom } = layout;
  const unit = Math.min(W, H); // text is sized like the border, so it fits wide sizes too
  const ink = light ? '#222222' : '#f2f2f2', soft = light ? '#6f6f6f' : '#bdbdbd';
  const bandMid = H - bottom / 2;
  const out = [];
  const center = (img) => img && out.push(layer(img, Math.round((W - img.width) / 2), Math.max(0, Math.round(bandMid - img.height / 2))));

  if (style.text === 'title') center(await textLine(group.title, { font: group.font, color: soft, px: unit * 0.04, maxW: W - 2 * border }));
  if (style.text === 'caption') center(await textLine(group.caption, { font: group.font, color: ink, px: unit * 0.055, maxW: W - 2 * border, italic: true }));
  if (style.text === 'info') {
    const exif = await readExif(file);
    const margin = Math.max(border, Math.round(W * 0.035)), maxW = W / 2 - margin - W * 0.01;
    const column = async (lines, right) => {
      const imgs = [];
      for (const [text, opts] of lines) imgs.push(await textLine(text, { font: 'Arial', maxW, ...opts }));
      const shown = imgs.filter(Boolean), gap = Math.round(W * 0.016);
      let y = bandMid - (shown.reduce((n, i) => n + i.height, 0) + gap * Math.max(0, shown.length - 1)) / 2;
      for (const img of shown) {
        out.push(layer(img, right ? W - margin - img.width : margin, Math.max(0, Math.round(y))));
        y += img.height + gap;
      }
    };
    await column([[exif.camera, { color: ink, px: unit * 0.038, bold: true }], [group.credit, { color: soft, px: unit * 0.03 }]], false);
    await column([[exif.exposure, { color: ink, px: unit * 0.033 }], [exif.lens, { color: soft, px: unit * 0.028 }]], true);
  }
  return out;
}

/* ---------- composing ---------- */

async function watermarked(img, watermarks) {
  const layers = await buildLayers(img, watermarks);
  return layers.length ? toRaw(fromRaw(img).composite(layers).ensureAlpha()) : img;
}

/** Watermarks only inside the box `inset` leaves, so Instagram's grid crop never cuts a mark off. */
async function watermarkedWithin(img, marks, inset) {
  const [l, t, r, b] = [inset.l, inset.t, inset.r, inset.b].map((n) => Math.max(0, n));
  if (!(l > 0 || t > 0 || r > 0 || b > 0) || img.width - l - r < 10 || img.height - t - b < 10) return watermarked(img, marks);
  const inner = await toRaw(fromRaw(img).extract({ left: l, top: t, width: img.width - l - r, height: img.height - t - b }));
  return toRaw(fromRaw(img).composite([layer(await watermarked(inner, marks), l, t)]).ensureAlpha());
}

/** The whole post (all slides side by side) as raw RGBA, plus the layout used. */
async function compose(base, file, settings, group, watermarks, { overrides, focus, k }) {
  const layout = computeLayout(base.source, canvasFor(settings), group, focus, k);
  const marks = settings.watermarks ? resolveForFile(watermarks, overrides, file) : [];
  const onSlides = settings.wmPlace === 'frame' || layout.slides > 1; // else on the photo itself
  const canvas = canvasFor(settings);
  const cut3 = settings.gridGuide && settings.platform === 'instagram' && canvas.id !== 'story' ? gridCrop(canvas) : { x: 0, y: 0 };
  const px = Math.round(cut3.x * layout.slideWidth), py = Math.round(cut3.y * layout.height);
  let photo = await toRaw(cut(base, layout.crop, layout.photo.width, layout.photo.height).ensureAlpha());
  if (marks.length && !onSlides) {
    const p = layout.photo;
    photo = await watermarkedWithin(photo, marks, { l: px - p.left, r: px - (layout.slideWidth - p.left - p.width), t: py - p.top, b: py - (layout.height - p.top - p.height) });
  }
  const bg = await background(base, group, layout.width, layout.height);
  let image = await toRaw(fromRaw(bg.image).composite([
    layer(photo, layout.photo.left, layout.photo.top),
    ...(await captions(file, group, layout, bg.light)),
  ]).ensureAlpha());

  if (marks.length && onSlides) {
    const parts = [];
    for (let i = 0; i < layout.slides; i++) {
      const slide = await toRaw(fromRaw(image).extract({ left: i * layout.slideWidth, top: 0, width: layout.slideWidth, height: layout.height }));
      parts.push(layer(await watermarkedWithin(slide, marks, { l: px, r: px, t: py, b: py }), i * layout.slideWidth, 0));
    }
    image = await toRaw(fromRaw(image).composite(parts).ensureAlpha());
  }
  return { image, layout };
}

/** Oriented size of the file, without decoding it where possible. */
async function sourceSize(file) {
  if (/\.(heic|heif)$/i.test(file)) {
    const full = await loadBase(file);
    return { width: full.width, height: full.height };
  }
  const m = await sharp(file, { failOn: 'none' }).metadata();
  const turned = m.orientation >= 5;
  return { width: turned ? m.height : m.width, height: turned ? m.width : m.height };
}

const sizes = new Map(); // file|mtime -> source size, so dragging a crop does not re-read it
async function cachedSize(file) {
  const key = `${file}|${(await fs.promises.stat(file)).mtimeMs}`;
  if (!sizes.has(key)) {
    sizes.set(key, await sourceSize(file));
    if (sizes.size > 200) sizes.delete(sizes.keys().next().value);
  }
  return sizes.get(key);
}

function warningsFor(layout) {
  return layout.upscale > 1.05 ? [`This photo is smaller than the chosen size and is enlarged ${Math.round((layout.upscale - 1) * 100)}%.`] : [];
}

/**
 * @param {string} file
 * @param {object} social Social mode settings
 * @param {Array} watermarks
 * @param {{overrides?:object, focus?:object, photoStyles?:object}} [opts] focus[file] = {x,y} of the
 *   crop; photoStyles[file] = settings for that photo alone
 */
async function renderSocialPreview(file, social, watermarks, opts = {}) {
  const settings = normalizeSocial(social);
  const source = await cachedSize(file);
  const group = settingsFor(settings, opts.photoStyles, file, source);
  const canvas = canvasFor(settings);
  const k = Math.min(1, PREVIEW_MAX / Math.max(canvas.w, canvas.h));
  const base = { ...(await previewBase(file, PREVIEW_SOURCE)), source };
  const focus = opts.focus && opts.focus[file];
  const { image, layout } = await compose(base, file, settings, group, watermarks, { overrides: opts.overrides, focus, k });
  const buf = await fromRaw(image).removeAlpha().jpeg({ quality: 88 }).toBuffer();
  const full = computeLayout(source, canvas, group, focus);
  return {
    dataUrl: 'data:image/jpeg;base64,' + buf.toString('base64'),
    width: layout.width, height: layout.height,
    layout: full, group: groupFor(source), warnings: warningsFor(full),
  };
}

function postPath(file, outDir, settings, i, slides) {
  const part = slides > 1 ? `_${i + 1}of${slides}` : '';
  return outputPath(file, outDir, PLATFORMS[settings.platform].suffix + part, '.jpg');
}

/** Outputs of a Social export that are already on disk. */
async function existingPosts(files, opts) {
  const settings = normalizeSocial(opts.social);
  const found = [];
  for (const file of files) {
    let size;
    try { size = await cachedSize(file); } catch { continue; } // the export reports unreadable photos
    const group = settingsFor(settings, opts.photoStyles, file, size);
    const slides = STYLES[group.style].slides ? group.slides : 1;
    for (let i = 0; i < slides; i++) found.push(postPath(file, opts.outDir, settings, i, slides));
  }
  return found.filter((p) => fs.existsSync(p));
}

/** Writes one post (several files for a panorama) as sRGB JPEG without metadata. */
async function exportSocialOne(file, watermarks, opts) {
  const settings = normalizeSocial(opts.social);
  const base = await loadBase(file);
  base.source = { width: base.width, height: base.height };
  const group = settingsFor(settings, opts.photoStyles, file, base.source);
  const { image, layout } = await compose(base, file, settings, group, watermarks, { overrides: opts.overrides, focus: opts.focus && opts.focus[file], k: 1 });
  await fs.promises.mkdir(opts.outDir, { recursive: true });
  const outputs = [];
  for (let i = 0; i < layout.slides; i++) {
    const out = claimPath(postPath(file, opts.outDir, settings, i, layout.slides), opts);
    await fromRaw(image)
      .extract({ left: i * layout.slideWidth, top: 0, width: layout.slideWidth, height: layout.height })
      .removeAlpha()
      .withIccProfile('srgb')
      .jpeg({ quality: 97, chromaSubsampling: '4:4:4' })
      .toFile(out);
    outputs.push(out);
  }
  return { input: file, output: outputs[0], outputs, warnings: warningsFor(layout).map((w) => `${path.basename(file)}: ${w}`) };
}

const exportSocialBatch = (files, watermarks, opts, onProgress, shouldCancel) =>
  exportBatch(files, watermarks, { ...opts, concurrency: 2 }, onProgress, shouldCancel, exportSocialOne);

module.exports = { renderSocialPreview, exportSocialOne, exportSocialBatch, existingPosts, formatExif };
