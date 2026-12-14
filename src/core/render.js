'use strict';
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { buildLayers } = require('./watermark');
const { resolveForFile } = require('./config');
const { readJpegInfo } = require('./jpegInfo');

const EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.heic', '.heif']);
const isHeic = (f) => /\.(heic|heif)$/i.test(f);
const isSupported = (f) => EXTS.has(path.extname(f).toLowerCase());

/** Decodes to oriented raw RGBA. Optionally downscales to maxWidth for previews. */
async function loadBase(file, maxWidth) {
  let input;
  let opts = { failOn: 'none' };
  if (isHeic(file)) {
    const decode = require('heic-decode');
    const img = await decode({ buffer: await fs.promises.readFile(file) });
    input = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
    opts = { raw: { width: img.width, height: img.height, channels: 4 } };
  } else {
    input = file;
  }
  let pipe = sharp(input, opts).rotate().ensureAlpha();
  if (maxWidth) pipe = pipe.resize({ width: maxWidth, withoutEnlargement: true });
  const { data, info } = await pipe.raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: 4 };
}

// The preview re-renders continuously while a slider or watermark is dragged, so the decoded
// photo is kept in memory instead of being read and resized again for every frame.
let cached = null;
async function previewBase(file, maxWidth) {
  const { mtimeMs, size } = await fs.promises.stat(file);
  const key = [file, mtimeMs, size, maxWidth].join('|');
  if (!cached || cached.key !== key) cached = { key, base: await loadBase(file, maxWidth) };
  return cached.base;
}

/** Returns a JPEG data URL of the photo with watermarks applied, for the live preview. */
async function renderPreview(file, watermarks, overrides = null, maxWidth = 1400) {
  const base = await previewBase(file, maxWidth);
  const out = {};
  const layers = await buildLayers(base, resolveForFile(watermarks, overrides, file), out);
  const buf = await sharp(base.data, { raw: { width: base.width, height: base.height, channels: 4 } })
    .composite(layers)
    .removeAlpha()
    .jpeg({ quality: 88 })
    .toBuffer();
  return { dataUrl: 'data:image/jpeg;base64,' + buf.toString('base64'), width: base.width, height: base.height, boxes: out.boxes };
}

/** Facts about a source file shown in the UI and used to match export settings. */
async function inspect(file) {
  const stat = await fs.promises.stat(file);
  if (isHeic(file)) {
    const full = await loadBase(file);
    return { file, bytes: stat.size, format: 'heic', width: full.width, height: full.height, note: 'Exports as JPEG' };
  }
  const buf = await fs.promises.readFile(file);
  const meta = await sharp(buf, { failOn: 'none' }).metadata();
  const o = meta.orientation && meta.orientation >= 5;
  const out = { file, bytes: stat.size, format: meta.format, width: o ? meta.height : meta.width, height: o ? meta.width : meta.height };
  if (meta.format === 'jpeg') Object.assign(out, readJpegInfo(buf));
  return out;
}

/** Encoder options that match the source file's format and quality. */
function encoderFor(meta, buf, opts) {
  const minQ = opts.minJpegQuality || 85;
  switch (meta.format) {
    case 'jpeg': {
      const info = readJpegInfo(buf);
      const quality = Math.max(minQ, info.quality || 92);
      const sub = info.subsampling === '4:4:4' ? '4:4:4' : '4:2:0';
      return { ext: null, apply: (p) => p.jpeg({ quality, chromaSubsampling: sub, progressive: info.progressive, optimiseCoding: true }), desc: `JPEG q${quality} ${sub}` };
    }
    case 'png':
      return { ext: null, apply: (p) => p.png({ compressionLevel: 9 }), desc: 'PNG lossless' };
    case 'webp': {
      const lossless = buf.slice(0, 64).includes(Buffer.from('VP8L'));
      return { ext: null, apply: (p) => p.webp(lossless ? { lossless: true } : { quality: 92 }), desc: lossless ? 'WebP lossless' : 'WebP q92' };
    }
    case 'tiff':
      return { ext: null, apply: (p) => p.tiff({ compression: 'lzw' }), desc: 'TIFF LZW' };
    default:
      return { ext: '.jpg', apply: (p) => p.jpeg({ quality: 95, chromaSubsampling: '4:4:4' }), desc: 'JPEG q95 4:4:4' };
  }
}

function outputPath(file, outDir, suffix, forcedExt) {
  const ext = forcedExt || path.extname(file);
  const name = path.basename(file, path.extname(file));
  let out = path.join(outDir, name + suffix + ext);
  if (path.resolve(out).toLowerCase() === path.resolve(file).toLowerCase()) out = path.join(outDir, name + '_wm' + ext);
  return out;
}

const pathKey = (p) => path.resolve(p).toLowerCase();

/**
 * The name to write: `out`, or "name (2).ext" and so on if this batch already uses it (two photos
 * with one name, or an original), or if it exists on disk and opts.keepBoth is set.
 */
function claimPath(out, opts) {
  const claimed = opts.claimed || new Set();
  const { dir, name, ext } = path.parse(out);
  let next = out;
  for (let n = 2; claimed.has(pathKey(next)) || (opts.keepBoth && fs.existsSync(next)); n++) next = path.join(dir, `${name} (${n})${ext}`);
  claimed.add(pathKey(next));
  return next;
}

/** Outputs of a watermark export that are already on disk. */
function existingOutputs(files, opts) {
  const suffix = opts.suffix == null ? '_wm' : opts.suffix;
  return files.map((f) => outputPath(f, opts.outDir, suffix, isHeic(f) ? '.jpg' : null)).filter((p) => fs.existsSync(p));
}

/** Watermarks one file at full resolution and writes it next to the chosen output dir. */
async function exportOne(file, watermarks, opts) {
  const base = await loadBase(file);
  const layers = await buildLayers(base, resolveForFile(watermarks, opts.overrides, file));
  await fs.promises.mkdir(opts.outDir, { recursive: true });

  let pipe, enc, ext, hasAlpha;
  if (isHeic(file)) {
    enc = encoderFor({ format: 'heif' }, null, opts);
    pipe = sharp(base.data, { raw: { width: base.width, height: base.height, channels: 4 } });
    hasAlpha = false;
  } else {
    const buf = await fs.promises.readFile(file);
    const meta = await sharp(buf, { failOn: 'none' }).metadata();
    enc = encoderFor(meta, buf, opts);
    pipe = sharp(buf, { failOn: 'none' }).rotate();
    if (opts.keepMetadata !== false) pipe = pipe.keepMetadata();
    else pipe = pipe.keepIccProfile();
    hasAlpha = !!meta.hasAlpha;
  }
  pipe = pipe.composite(layers);
  if (!hasAlpha && enc.desc.startsWith('JPEG')) pipe = pipe.removeAlpha();
  ext = enc.ext;
  const out = claimPath(outputPath(file, opts.outDir, opts.suffix == null ? '_wm' : opts.suffix, ext), opts);
  await enc.apply(pipe).toFile(out);
  return { input: file, output: out, encoder: enc.desc };
}

/** Finds supported images in the given files and folders. */
async function collectImages(paths, recursive = false) {
  const found = [];
  async function walk(p, depth) {
    const st = await fs.promises.stat(p).catch(() => null);
    if (!st) return;
    if (st.isDirectory()) {
      if (depth > 0 && !recursive) return;
      const entries = await fs.promises.readdir(p);
      entries.sort();
      for (const e of entries) if (!e.startsWith('.')) await walk(path.join(p, e), depth + 1);
    } else if (isSupported(p)) found.push(p);
  }
  for (const p of paths) await walk(p, 0);
  return [...new Set(found)];
}

/** Runs `one` (exportOne unless given) over files with limited concurrency; reports progress, never throws per file. */
async function exportBatch(files, watermarks, opts, onProgress = () => {}, shouldCancel = () => false, one = exportOne) {
  const results = [];
  let next = 0, done = 0;
  opts = { ...opts, claimed: new Set(files.map(pathKey)) }; // no output may replace a photo being exported
  const worker = async () => {
    while (next < files.length && !shouldCancel()) {
      const file = files[next++];
      try {
        results.push({ ok: true, ...(await one(file, watermarks, opts)) });
      } catch (err) {
        results.push({ ok: false, input: file, error: String(err && err.message || err) });
      }
      onProgress({ done: ++done, total: files.length, file });
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency || 2, files.length) }, worker));
  return results;
}

module.exports = { renderPreview, inspect, exportOne, exportBatch, collectImages, isSupported, loadBase, previewBase, outputPath, claimPath, existingOutputs };
