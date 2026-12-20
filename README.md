# Photo Watermarker

Desktop app (Windows, macOS Intel and Apple Silicon, Linux) that batch-watermarks photos with image and text watermarks, then saves each one in its original format at matching quality.

## Features
- Add single photos, many photos, or a whole folder (File menu, buttons, or drag and drop). JPEG, PNG, WebP, TIFF, HEIC/HEIF.
- Any number of watermarks, each an **image** or **text** created in the app (any installed font the image engine can draw, bold/italic, color, soft shadow, auto-contrast).
- Per watermark: 9-point position, margin, X/Y offset, scale (% of photo width), rotation, opacity, recolor (white, black, off-white, a custom color, or auto white or black per photo), tiling with gap.
- **Drag to place:** drag any watermark on the preview to put it exactly where you want (for example next to the action, away from crops). It snaps to the center and margin lines (hold Shift to turn snapping off), and arrow keys nudge it (Shift for bigger steps). Positions are saved per photo, stored as a fraction of the photo so they hold at any resolution, and the mark can never leave the photo. "Apply to all photos" reuses a position everywhere; "Reset this photo" goes back to the preset position. Tiled marks can't be dragged.
- Best-practice style presets (Signature corner, Proof center, Proof tiled) and inline tips on opacity, margin and size.
- Live preview that uses the same engine as export. Save, import and export presets as JSON.
- Output: same format and pixel size as the original, EXIF and color profile kept, originals never overwritten.
  - JPEG is re-saved at the quality and chroma subsampling estimated from the original's quantization tables (never below 85).
  - PNG stays lossless, WebP keeps lossless/lossy mode, TIFF uses LZW.
  - HEIC photos export as high-quality JPEG (q95, 4:4:4) because the image library cannot write HEIC. HEIC metadata is not carried over.
- **Social mode** (View > Social, Ctrl+2): format photos for Instagram and Facebook. See below.
- Before an export overwrites files, the app asks: Replace, Keep both (adds a number) or Cancel. Photos with the same name in one batch are always numbered.
- Auto-update from GitHub Releases (checks at launch; Help > Check for Updates checks on demand).

## Social mode
Switch with the Watermark / Social buttons or the View menu, pick a platform and post size (Instagram starts at 4:5), then one of four Fill choices: Photo color, Blurred, White or Black. Every photo is fitted whole onto the same canvas, so nothing is cropped and a post can mix portraits and landscapes. The older styles are under **Advanced styles**. Portraits and landscapes each keep their own style and settings, so a mixed batch exports in one click (square photos follow portraits). Tick **Just this photo** to give one photo its own style, fill, border and text; it gets a dot in the list, and unticking returns it to the shared settings.

- **Sizes:** Instagram 4:5 (1080x1350), 3:4 (1080x1440), square, 1.91:1 and Story 9:16. Facebook 4:5 (1638x2048 or 1080x1350), square, 1.91:1 and Story.
- **Styles:** full bleed, thin border, wide border, gallery mat with a title, fill white or black, floating color, blurred fill, instant print with a caption, info strip (camera, lens and exposure from the photo), and a seamless panorama split into 2 or 3 carousel slides.
- **Adjust:** fill color (including one picked from the photo), border width, and which part of a cropped photo is kept (drag it, or use the arrow keys).
- **Profile grid:** Instagram's grid shows 3:4 tiles; the preview shades what it cuts off.
- **Watermarks** are optional and go on the photo or on the whole frame. Positions are set in Watermark mode. On a panorama they are applied to each slide.
- **Export:** sRGB JPEG, quality 97, named `_ig` or `_fb`, with location and camera metadata removed. A photo smaller than the chosen size is enlarged and reported.

## Develop
```bash
npm install
npm start          # run the app
npm test           # unit + integration tests (core engine)
xvfb-run -a node tests/smoke.js   # end-to-end UI test (Linux; omit xvfb-run on desktop)
npm run pack       # unpacked build in dist/
```

## Release and updates
Either push a version tag, or push a `release/*` branch and let CI create the tag from `package.json`:
```bash
npm version patch                      # bumps package.json, commits and tags locally
git push origin v0.1.1                 # option 1: tag push
git push origin HEAD:release/v0.1.1    # option 2: branch push, CI creates tag v0.1.1
```
CI tests, builds installers for all three platforms, then publishes the GitHub Release automatically once every platform has built (remove the `publish` job in `release.yml` to review drafts by hand). Installed apps check the latest release on launch, download it, and offer "Restart and update". The version in `package.json` must be new once a release is published; an unpublished draft from a failed run is replaced automatically.
Unsigned builds work but show OS warnings; add the signing secrets listed in `.github/workflows/release.yml` to remove them.

## Layout
`src/core` image engine (no Electron), `src/main` Electron main process, `src/renderer` UI, `mockup/` design mockups.

## Known limits
- 16-bit PNG/TIFF are processed as 8-bit.
- Text uses fonts installed on the machine; shared presets fall back to a generic font if one is missing.
