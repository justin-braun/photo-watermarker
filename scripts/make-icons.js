'use strict';
// Generates build/icon.png (1024x1024). electron-builder derives .icns/.ico from it.
const sharp = require('sharp');
const path = require('path');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a8f78"/><stop offset="1" stop-color="#14473b"/></linearGradient>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6aa0d0"/><stop offset="1" stop-color="#f0d3a8"/></linearGradient>
    <clipPath id="photo"><rect x="190" y="250" width="644" height="480" rx="40"/></clipPath>
  </defs>
  <rect x="40" y="40" width="944" height="944" rx="210" fill="url(#bg)"/>
  <g clip-path="url(#photo)">
    <rect x="190" y="250" width="644" height="480" fill="url(#sky)"/>
    <circle cx="640" cy="400" r="48" fill="#fbe3b0"/>
    <path d="M190 620 L350 470 L470 580 L600 440 L834 640 V730 H190Z" fill="#4f6577"/>
    <path d="M190 690 L400 570 L560 680 L834 590 V730 H190Z" fill="#2b3f37"/>
    <g fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="30" stroke-linecap="round">
      <path d="M560 760 L900 520"/><path d="M660 780 L930 590" /></g>
  </g>
  <rect x="190" y="250" width="644" height="480" rx="40" fill="none" stroke="#fff" stroke-width="22"/>
</svg>`;

sharp(Buffer.from(svg)).png().toFile(path.join(__dirname, '../build/icon.png')).then(() => console.log('wrote build/icon.png'));
