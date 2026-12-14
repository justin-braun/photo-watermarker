'use strict';
const sharp = require('sharp');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wm-'));

/** Gradient photo so JPEG quality settings have real content to compress. */
async function makePhoto(w = 1200, h = 800) {
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    px[i] = (x * 255) / w; px[i + 1] = (y * 255) / h; px[i + 2] = 90 + ((x * y) % 97);
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } });
}

async function makeLogo(file, w = 300, h = 120, color = '#ff0000') {
  await sharp({ create: { width: w, height: h, channels: 4, background: color } }).png().toFile(file);
  return file;
}
module.exports = { tmp, makePhoto, makeLogo };
