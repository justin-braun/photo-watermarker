'use strict';

const POSITIONS = 9; // 0..8, row-major: 0 top-left ... 8 bottom-right

/** Default values and best-practice style presets (all sizes are % of photo width). */
const STYLES = {
  corner: { position: 8, margin: 3, offsetX: 0, offsetY: 0, scale: 16, rotation: 0, opacity: 60, tile: { enabled: false, gap: 14 } },
  center: { position: 4, margin: 0, offsetX: 0, offsetY: 0, scale: 45, rotation: -30, opacity: 30, tile: { enabled: false, gap: 14 } },
  tile: { position: 4, margin: 0, offsetX: 0, offsetY: 0, scale: 14, rotation: -30, opacity: 18, tile: { enabled: true, gap: 14 } },
};

function newWatermark(type = 'image', overrides = {}) {
  const base = {
    id: Math.random().toString(36).slice(2, 10),
    type, // 'image' | 'text'
    enabled: true,
    file: '', // image watermark path
    text: 'Your name',
    font: 'Georgia',
    bold: false,
    italic: false,
    color: '#ffffff', // text color
    shadow: true,
    autoContrast: false, // pick white/black from the photo under the mark
    recolor: { enabled: false, color: '#ffffff', auto: false }, // image watermarks; auto: white or black per photo
    custom: null, // {x, y}: mark center as fractions of the photo (0..1); overrides position/margin/offset
    ...JSON.parse(JSON.stringify(STYLES.corner)),
  };
  if (type === 'text') base.scale = 28;
  return { ...base, ...overrides };
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+n) ? +n : lo));
const hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(c) ? c : d);

/** Returns a safe, complete copy of a watermark config. */
function normalizeWatermark(w) {
  const d = newWatermark(w && w.type === 'text' ? 'text' : 'image');
  const o = { ...d, ...(w || {}) };
  return {
    id: String(o.id),
    type: o.type === 'text' ? 'text' : 'image',
    enabled: o.enabled !== false,
    file: String(o.file || ''),
    text: String(o.text == null ? '' : o.text),
    font: String(o.font || 'Georgia'),
    bold: !!o.bold,
    italic: !!o.italic,
    color: hex(o.color, '#ffffff'),
    shadow: !!o.shadow,
    autoContrast: !!o.autoContrast,
    recolor: { enabled: !!(o.recolor && o.recolor.enabled), color: hex(o.recolor && o.recolor.color, '#ffffff'), auto: !!(o.recolor && o.recolor.auto) },
    custom: o.custom && Number.isFinite(+o.custom.x) && Number.isFinite(+o.custom.y)
      ? { x: clamp(o.custom.x, 0, 1), y: clamp(o.custom.y, 0, 1) } : null,
    position: Math.round(clamp(o.position, 0, POSITIONS - 1)),
    margin: clamp(o.margin, 0, 30),
    offsetX: clamp(o.offsetX, -50, 50),
    offsetY: clamp(o.offsetY, -50, 50),
    scale: clamp(o.scale, 1, 100),
    rotation: clamp(o.rotation, -180, 180),
    opacity: clamp(o.opacity, 0, 100),
    tile: { enabled: !!(o.tile && o.tile.enabled), gap: clamp(o.tile && o.tile.gap, 0, 100) },
  };
}

/** Non-blocking advice for placement, opacity and size. */
function adviceFor(w) {
  const tips = [];
  if (w.tile.enabled) {
    if (w.opacity > 30) tips.push('Tiled marks read best at 15 to 25% opacity.');
  } else if (w.position === 4) {
    if (w.opacity > 45) tips.push('Centered marks cover the subject. Try 25 to 40% opacity.');
  } else {
    if (w.opacity < 35) tips.push('Corner marks under 35% opacity are easy to crop or clone out.');
    if (w.opacity > 80) tips.push('Above 80% opacity pulls attention from the photo.');
    if (w.margin < 2) tips.push('Keep at least 2% margin so prints and crops do not clip it.');
    const max = w.type === 'text' ? 40 : 25;
    if (w.scale > max) tips.push(`Corner marks usually work at ${w.type === 'text' ? '20 to 35' : '10 to 20'}% of width.`);
  }
  return tips;
}

/**
 * Applies per-photo placement overrides. overrides[file][watermarkId] is {x,y} (drag position
 * for that photo), false (force the preset position), or absent (use the watermark's own custom).
 */
function resolveForFile(watermarks, overrides, file) {
  const forFile = (overrides && overrides[file]) || {};
  return watermarks.map((w) => {
    const o = forFile[w.id];
    return o === undefined ? w : { ...w, custom: o || null };
  });
}

const wmConfigApi = { STYLES, newWatermark, normalizeWatermark, adviceFor, resolveForFile };
if (typeof module !== 'undefined' && module.exports) module.exports = wmConfigApi;
else window.WMConfig = wmConfigApi;
