'use strict';
const sharp = require('sharp');
const { normalizeWatermark } = require('./config');

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };
const MAX_TILES = 2000;

const escapeXml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const hexToRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const luminance = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** Multiplies every pixel's alpha by `opacity` (0-100). Mutates raw RGBA data. */
function applyOpacity(data, opacity) {
  if (opacity >= 100) return;
  const f = opacity / 100;
  for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i] * f);
}

/** Replaces RGB of every pixel with `color`, keeping alpha (silhouette recolor). */
function recolorRaw(data, color) {
  const [r, g, b] = hexToRgb(color);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
}

// Drawing the SVG text is by far the slowest step, and it does not depend on size, opacity,
// rotation or position, so the drawn glyphs are kept for the live preview.
const textCache = new Map(); // svg -> Promise of a trimmed raw RGBA bitmap
const TEXT_CACHE_MAX = 20;

function drawText(svg) {
  let drawn = textCache.get(svg);
  if (!drawn) {
    drawn = oneAtATime(async () => {
      const png = await sharp(Buffer.from(svg)).png().toBuffer();
      return sharp(png).trim({ threshold: 1 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    });
    drawn.catch(() => textCache.delete(svg));
    textCache.set(svg, drawn);
    if (textCache.size > TEXT_CACHE_MAX) textCache.delete(textCache.keys().next().value);
  }
  return drawn;
}

// Drawing two SVGs with text at the same moment can crash the image library (segmentation fault,
// seen on Windows), so every such draw goes through this queue and runs one at a time.
let textQueue = Promise.resolve();
function oneAtATime(job) {
  const result = textQueue.then(job);
  textQueue = result.catch(() => {});
  return result;
}

/** SVG font-family value for one installed font, quoted so names with digits or quotes work. */
const fontFamily = (name) => escapeXml(`'${String(name).replace(/[\\']/g, '\\$&')}', sans-serif`);

/**
 * Keeps the families the image engine can really draw. It does not find every font the system
 * lists (it silently substitutes another), so each one is drawn and compared with that fallback.
 */
async function usableFonts(families) {
  const draw = (name) => oneAtATime(() => sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="60"><text x="4" y="44" font-family="${fontFamily(name)}" font-size="36">Sample Quilt 123</text></svg>`,
  )).raw().toBuffer());
  const fallback = await draw('no-such-font-fallback-probe');
  const names = [...new Set(families)].sort((a, b) => a.localeCompare(b));
  const keep = [];
  // One after another, so a preview can take its turn between two fonts.
  for (const name of names) if (!(await draw(name)).equals(fallback)) keep.push(name);
  return keep;
}

/** The text drawn tightly at a 200 px font size, to be scaled by the caller. */
async function drawString(w, color) {
  const size = 200;
  const text = w.text || ' ';
  const width = Math.ceil(text.length * size * 0.95) + size * 2;
  const height = size * 3;
  const shadowColor = luminance(...hexToRgb(color)) > 0.5 ? '#000000' : '#ffffff';
  const family = fontFamily(w.font);
  const shadow = w.shadow
    ? `<filter id="s" x="-20%" y="-20%" width="140%" height="160%"><feGaussianBlur in="SourceAlpha" stdDeviation="${size * 0.03}"/><feOffset dx="0" dy="${size * 0.04}" result="b"/><feFlood flood-color="${shadowColor}" flood-opacity="0.55"/><feComposite in2="b" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shadow}<text x="${size}" y="${size * 1.9}" font-family="${family}" font-size="${size}" font-weight="${w.bold ? 700 : 400}" font-style="${w.italic ? 'italic' : 'normal'}" fill="${color}"${w.shadow ? ' filter="url(#s)"' : ''} xml:space="preserve">${escapeXml(text)}</text></svg>`;
  return drawText(svg);
}

/** Renders text to a tight transparent RGBA bitmap whose width is `targetW`. */
async function renderText(w, targetW, color) {
  const { data, info } = await drawString(w, color);
  // resize() returns a new buffer, so callers can change opacity without touching the cached one
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .resize({ width: Math.max(1, targetW) }).raw().toBuffer({ resolveWithObject: true });
}

async function renderImageMark(w, targetW) {
  const run = () => sharp(w.file, { failOn: 'none' })
    .rotate()
    .ensureAlpha()
    .resize({ width: Math.max(1, targetW) })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return /\.svg$/i.test(w.file) ? oneAtATime(run) : run(); // an SVG logo may contain text
}

/** @returns {{data:Buffer,width:number,height:number}} unrotated mark with opacity applied */
async function buildMark(w, photoW, colorOverride) {
  const targetW = Math.round((w.scale / 100) * photoW);
  let res;
  if (w.type === 'text') {
    if (!w.text.trim()) return null;
    res = await renderText(w, targetW, colorOverride || w.color);
  } else {
    if (!w.file) return null;
    res = await renderImageMark(w, targetW);
    if (w.recolor.enabled) recolorRaw(res.data, colorOverride || w.recolor.color);
  }
  applyOpacity(res.data, w.opacity);
  return { data: res.data, width: res.info.width, height: res.info.height };
}

async function rotateMark(mark, degrees) {
  if (!degrees) return mark;
  const { data, info } = await sharp(mark.data, { raw: { width: mark.width, height: mark.height, channels: 4 } })
    .rotate(degrees, { background: TRANSPARENT })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Top-left for a mark of size (mw, mh) inside a W x H photo. */
function placeMark(w, mw, mh, W, H) {
  if (w.custom) {
    // Dragged position: center the mark there, but never let it cross the photo edge.
    const left = Math.min(Math.max(0, W - mw), Math.max(0, Math.round(w.custom.x * W - mw / 2)));
    const top = Math.min(Math.max(0, H - mh), Math.max(0, Math.round(w.custom.y * H - mh / 2)));
    return { left, top };
  }
  const col = w.position % 3;
  const row = Math.floor(w.position / 3);
  const m = (w.margin / 100) * W;
  const x = col === 0 ? m : col === 1 ? (W - mw) / 2 : W - mw - m;
  const y = row === 0 ? m : row === 1 ? (H - mh) / 2 : H - mh - m;
  return { left: Math.round(x + (w.offsetX / 100) * W), top: Math.round(y + (w.offsetY / 100) * W) };
}

/** Mean luminance (0-1) of the photo area under a rectangle, sampled sparsely. */
function regionLuminance(base, left, top, mw, mh) {
  const x0 = Math.max(0, left), y0 = Math.max(0, top);
  const x1 = Math.min(base.width, left + mw), y1 = Math.min(base.height, top + mh);
  if (x1 <= x0 || y1 <= y0) return 0.5;
  const stepX = Math.max(1, Math.floor((x1 - x0) / 40));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 40));
  let sum = 0, n = 0;
  for (let y = y0; y < y1; y += stepY) {
    for (let x = x0; x < x1; x += stepX) {
      const i = (y * base.width + x) * base.channels;
      sum += luminance(base.data[i], base.data[i + 1], base.data[i + 2]);
      n++;
    }
  }
  return n ? sum / n : 0.5;
}

/** Converts a raw mark to a composite layer, cropping any part outside the photo. */
async function toLayer(mark, left, top, W, H) {
  const x0 = Math.max(0, left), y0 = Math.max(0, top);
  const x1 = Math.min(W, left + mark.width), y1 = Math.min(H, top + mark.height);
  if (x1 <= x0 || y1 <= y0) return null;
  let img = sharp(mark.data, { raw: { width: mark.width, height: mark.height, channels: 4 } });
  if (x0 !== left || y0 !== top || x1 - x0 !== mark.width || y1 - y0 !== mark.height) {
    img = img.extract({ left: x0 - left, top: y0 - top, width: x1 - x0, height: y1 - y0 });
  }
  return { input: await img.png().toBuffer(), left: x0, top: y0 };
}

/**
 * Builds composite layers for all enabled watermarks.
 * @param {{data:Buffer,width:number,height:number,channels:number}} base decoded photo (raw)
 * @param {{boxes?:Array}} [out] if given, `out.boxes` receives each placed (non-tiled) mark's
 *   normalized bounding box {id,x,y,w,h}, which the UI uses for drag handles.
 */
async function buildLayers(base, watermarks, out) {
  if (out) out.boxes = [];
  const W = base.width, H = base.height;
  const layers = [];
  for (const raw of watermarks) {
    const w = normalizeWatermark(raw);
    if (!w.enabled) continue;
    // Auto colors start as black and switch to white if the photo under the mark is dark.
    const auto = w.type === 'text' ? w.autoContrast : w.recolor.enabled && w.recolor.auto;
    let mark = await buildMark(w, W, auto ? '#000000' : undefined);
    if (!mark) continue;

    if (w.tile.enabled) {
      // tiled marks cover the whole photo, so the whole photo decides their color
      if (auto && regionLuminance(base, 0, 0, W, H) < 0.5) mark = await buildMark(w, W, '#ffffff');
      layers.push(...(await tileLayers(w, mark, W, H)));
      continue;
    }
    let rotated = await rotateMark(mark, w.rotation);
    let pos = placeMark(w, rotated.width, rotated.height, W, H);
    if (auto) {
      const light = regionLuminance(base, pos.left, pos.top, rotated.width, rotated.height) < 0.5;
      if (light) { // dark area: switch from the provisional black to white
        mark = await buildMark(w, W, '#ffffff');
        rotated = await rotateMark(mark, w.rotation);
        pos = placeMark(w, rotated.width, rotated.height, W, H);
      }
    }
    const layer = await toLayer(rotated, pos.left, pos.top, W, H);
    if (layer) layers.push(layer);
    if (out) out.boxes.push({ id: w.id, x: pos.left / W, y: pos.top / H, w: rotated.width / W, h: rotated.height / H });
  }
  return layers;
}

/** Repeats the mark on a grid rotated about the photo center, staggering alternate rows. */
async function tileLayers(w, mark, W, H) {
  const rotated = await rotateMark(mark, w.rotation);
  const gap = Math.max(0, (w.tile.gap / 100) * W);
  const cw = mark.width + gap, ch = mark.height + gap;
  const diag = Math.hypot(W, H);
  const cols = Math.ceil(diag / cw) + 2, rows = Math.ceil(diag / ch) + 2;
  if (cols * rows > MAX_TILES * 4) return [];
  const rad = (w.rotation * Math.PI) / 180; // sharp rotates clockwise; match for positions
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const cx = W / 2, cy = H / 2;
  const whole = await sharp(rotated.data, { raw: { width: rotated.width, height: rotated.height, channels: 4 } }).png().toBuffer();
  const layers = [];
  for (let r = -Math.floor(rows / 2); r <= Math.ceil(rows / 2); r++) {
    for (let c = -Math.floor(cols / 2); c <= Math.ceil(cols / 2); c++) {
      const gx = c * cw + (Math.abs(r) % 2 ? cw / 2 : 0);
      const gy = r * ch;
      const px = cx + gx * cos - gy * sin;
      const py = cy + gx * sin + gy * cos;
      const left = Math.round(px - rotated.width / 2);
      const top = Math.round(py - rotated.height / 2);
      if (left >= W || top >= H || left + rotated.width <= 0 || top + rotated.height <= 0) continue;
      if (left >= 0 && top >= 0 && left + rotated.width <= W && top + rotated.height <= H) layers.push({ input: whole, left, top });
      else {
        const l = await toLayer(rotated, left, top, W, H);
        if (l) layers.push(l);
      }
      if (layers.length >= MAX_TILES) return layers;
    }
  }
  return layers;
}

module.exports = { buildLayers, buildMark, placeMark, regionLuminance, applyOpacity, recolorRaw, renderText, drawString, usableFonts };
