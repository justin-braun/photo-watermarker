'use strict';
// Estimates JPEG quality and chroma subsampling by reading the file's own
// quantization tables, so re-saves can match the original.

// IJG standard luminance table (zigzag order), used by libjpeg at quality 50.
const STD_LUMA = [
  16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40, 26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51,
  56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87, 95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99,
];

/** Quality (1-100) that libjpeg would need to produce the given luma table. */
function qualityFromLumaTable(table) {
  let num = 0;
  let den = 0;
  for (let i = 0; i < 64; i++) {
    // Entries clamped at 1 carry no scale information.
    if (table[i] > 1) {
      num += table[i];
      den += STD_LUMA[i];
    }
  }
  if (den === 0) return 100;
  const scale = (num * 100) / den;
  const q = scale <= 100 ? (200 - scale) / 2 : 5000 / scale;
  return Math.max(1, Math.min(100, Math.round(q)));
}

/**
 * @param {Buffer} buf JPEG file bytes
 * @returns {{quality:number|null, subsampling:'4:4:4'|'4:2:2'|'4:2:0'|'4:4:0'|null, progressive:boolean}}
 */
function readJpegInfo(buf) {
  const info = { quality: null, subsampling: null, progressive: false };
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return info;
  let lumaTable = null;
  let pos = 2;
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff) { pos++; continue; }
    const marker = buf[pos + 1];
    if (marker === 0xff) { pos++; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { pos += 2; continue; }
    const len = buf.readUInt16BE(pos + 2);
    const seg = pos + 4;
    if (marker === 0xdb) {
      let p = seg;
      const end = pos + 2 + len;
      while (p < end) {
        const pq = buf[p] >> 4;
        const tq = buf[p] & 15;
        p++;
        const table = [];
        for (let i = 0; i < 64; i++) {
          table.push(pq ? buf.readUInt16BE(p) : buf[p]);
          p += pq ? 2 : 1;
        }
        if (tq === 0 && !lumaTable) lumaTable = table;
      }
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      info.progressive = marker === 0xc2;
      const n = buf[seg + 5];
      if (n >= 3) {
        const comp = (i) => buf[seg + 6 + i * 3 + 1];
        const h = comp(0) >> 4;
        const v = comp(0) & 15;
        const sameChroma = comp(1) === 0x11 && comp(2) === 0x11;
        if (sameChroma) {
          if (h === 1 && v === 1) info.subsampling = '4:4:4';
          else if (h === 2 && v === 1) info.subsampling = '4:2:2';
          else if (h === 2 && v === 2) info.subsampling = '4:2:0';
          else if (h === 1 && v === 2) info.subsampling = '4:4:0';
        }
      } else if (n === 1) {
        info.subsampling = '4:4:4';
      }
    } else if (marker === 0xda) {
      break; // start of scan: all tables seen
    }
    pos += 2 + len;
  }
  if (lumaTable) info.quality = qualityFromLumaTable(lumaTable);
  return info;
}

module.exports = { readJpegInfo, qualityFromLumaTable, STD_LUMA };
