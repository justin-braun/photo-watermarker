'use strict';
// Sizes, styles and layout geometry for Social mode. No image work here, so the window can use it too.
(function () {
  const PLATFORMS = {
    instagram: {
      label: 'Instagram', suffix: '_ig',
      sizes: [
        { id: '3x4', label: 'Portrait 3:4', w: 1080, h: 1440 },
        { id: '4x5', label: 'Portrait 4:5', w: 1080, h: 1350 },
        { id: '1x1', label: 'Square', w: 1080, h: 1080 },
        { id: 'wide', label: 'Landscape 1.91:1', w: 1080, h: 566 },
        { id: 'story', label: 'Story 9:16', w: 1080, h: 1920 },
      ],
    },
    facebook: {
      label: 'Facebook', suffix: '_fb',
      sizes: [
        { id: '4x5', label: 'Portrait 4:5, high', w: 1638, h: 2048 },
        { id: '4x5s', label: 'Portrait 4:5', w: 1080, h: 1350 },
        { id: '1x1', label: 'Square', w: 2048, h: 2048 },
        { id: 'wide', label: 'Landscape 1.91:1', w: 2048, h: 1072 },
        { id: 'story', label: 'Story 9:16', w: 1080, h: 1920 },
      ],
    },
  };

  const FILLS = { white: '#ffffff', black: '#000000', offwhite: '#f3efe7' };

  // border: default width in % of the canvas's shorter side (null = the style has no border)
  // bottom: height of the caption band below the photo, in canvas pixels
  const STYLES = {
    full: { label: 'Full bleed', border: null, alwaysCrop: true, fill: 'white' },
    thin: { label: 'Thin border', border: 3, fill: 'white' },
    wide: { label: 'Wide border', border: 10, fill: 'black' },
    mat: { label: 'Gallery mat', border: 9.3, fill: 'offwhite', text: 'title', bottom: (H, b) => b * 1.7 },
    white: { label: 'Fill, white', border: 0, fill: 'white', whole: true },
    black: { label: 'Fill, black', border: 0, fill: 'black', whole: true },
    float: { label: 'Floating color', border: 6.5, fill: 'photo', whole: true },
    blur: { label: 'Blurred fill', border: 0, fill: 'blur', whole: true },
    print: { label: 'Instant print', border: 6.5, fill: 'offwhite', text: 'caption', bottom: (H) => H * 0.2 },
    info: { label: 'Info strip', border: 3.7, fill: 'white', text: 'info', bottom: (H) => H * 0.14 },
    pano: { label: 'Seamless panorama', border: null, alwaysCrop: true, fill: 'white', slides: true },
  };

  const clamp = (n, lo, hi, d) => (n !== null && n !== '' && Number.isFinite(+n) ? Math.min(hi, Math.max(lo, +n)) : d);
  const hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(c) ? c : d);
  const str = (v) => (v == null ? '' : String(v));

  /** Settings a style starts with. `group` is 'portrait' or 'landscape'. */
  function styleDefaults(style, group) {
    const s = STYLES[style];
    return { style, border: s.border || 0, fill: s.fill, crop: !s.whole && group === 'portrait' };
  }

  function normalizeGroup(o, group) {
    const fallback = group === 'portrait' ? 'thin' : 'white';
    const style = o && STYLES[o.style] ? o.style : fallback;
    const s = { ...styleDefaults(style, group), ...(o || {}), style };
    return {
      style,
      border: clamp(s.border, 0, 15, STYLES[style].border || 0),
      fill: ['white', 'black', 'offwhite', 'photo', 'custom', 'blur'].includes(s.fill) ? s.fill : STYLES[style].fill,
      color: hex(s.color, '#6d4c5e'),
      crop: !!s.crop,
      title: str(s.title),
      caption: str(s.caption),
      credit: str(s.credit),
      font: str(s.font) || 'Georgia',
      slides: Math.round(clamp(s.slides, 2, 3, 2)),
    };
  }

  /** Returns a safe, complete copy of the Social mode settings. */
  function normalizeSocial(o) {
    const s = o || {};
    const platform = PLATFORMS[s.platform] ? s.platform : 'instagram';
    const size = {};
    for (const [name, p] of Object.entries(PLATFORMS)) {
      const id = s.size && s.size[name];
      size[name] = p.sizes.some((z) => z.id === id) ? id : p.sizes[0].id;
    }
    return {
      platform,
      size,
      watermarks: s.watermarks !== false,
      wmPlace: s.wmPlace === 'frame' ? 'frame' : 'photo',
      gridGuide: s.gridGuide !== false,
      portrait: normalizeGroup(s.portrait, 'portrait'),
      landscape: normalizeGroup(s.landscape, 'landscape'),
    };
  }

  const canvasFor = (settings) => PLATFORMS[settings.platform].sizes.find((z) => z.id === settings.size[settings.platform]);
  /** Square photos follow the portrait settings. */
  const groupFor = (photo) => (photo.width > photo.height ? 'landscape' : 'portrait');

  /**
   * Where everything goes. `photo` is the slot on the canvas in pixels, `crop` the part of the
   * source shown in it as fractions (0..1), so it holds for any resolution of the source.
   * @param {{width:number,height:number}} src oriented source size
   * @param {{w:number,h:number}} canvas size of one slide
   * @param {object} group normalized portrait or landscape settings
   * @param {{x:number,y:number}} [focus] which part a crop keeps: 0 left/top ... 1 right/bottom
   * @param {number} [k] scale of the output (below 1 for previews)
   */
  function computeLayout(src, canvas, group, focus, k = 1) {
    const style = STYLES[group.style];
    const W = Math.round(canvas.w * k), H = Math.round(canvas.h * k);
    const slides = style.slides ? group.slides : 1;
    const width = W * slides;
    const border = style.border === null ? 0 : Math.round((Math.min(W, H) * group.border) / 100); // by the short side, so wide sizes are not all frame
    const bottom = style.bottom ? Math.max(border, Math.round(style.bottom(H, border))) : border;
    const inner = { left: border, top: border, width: width - 2 * border, height: H - border - bottom };
    let photo, crop;
    if (style.alwaysCrop || group.crop) {
      const slot = inner.width / inner.height, own = src.width / src.height;
      const w = own > slot ? slot / own : 1, h = own > slot ? 1 : own / slot;
      photo = inner;
      crop = { x: (1 - w) * clamp(focus && focus.x, 0, 1, 0.5), y: (1 - h) * clamp(focus && focus.y, 0, 1, 0.5), w, h };
    } else {
      const fit = Math.min(inner.width / src.width, inner.height / src.height);
      const w = Math.max(1, Math.round(src.width * fit)), h = Math.max(1, Math.round(src.height * fit));
      photo = { left: inner.left + Math.round((inner.width - w) / 2), top: inner.top + Math.round((inner.height - h) / 2), width: w, height: h };
      crop = { x: 0, y: 0, w: 1, h: 1 };
    }
    const upscale = photo.width / k / (crop.w * src.width);
    return { width, height: H, slideWidth: W, slides, border, bottom, photo, crop, upscale };
  }

  /** The part of a post Instagram shows in the 3:4 profile grid, as fractions cut from each edge. */
  function gridCrop(canvas) {
    const x = Math.max(0, 1 - (canvas.h * 3) / 4 / canvas.w) / 2;
    const y = Math.max(0, 1 - (canvas.w * 4) / 3 / canvas.h) / 2;
    return { x, y };
  }

  /** The settings a photo uses: its own from photoStyles[file], else those of its orientation. */
  function settingsFor(settings, photoStyles, file, photo) {
    const g = groupFor(photo), own = photoStyles && photoStyles[file];
    return own ? normalizeGroup(own, g) : settings[g];
  }

  const api = { settingsFor, PLATFORMS, FILLS, STYLES, styleDefaults, normalizeSocial, canvasFor, groupFor, computeLayout, gridCrop };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.SocialConfig = api;
})();
