# Photo Watermarker

Desktop app (Windows, macOS Intel and Apple Silicon, Linux) that batch-watermarks photos with image and text watermarks, then saves each one in its original format at matching quality.

## Features
- Add single photos, many photos, or a whole folder (File menu, buttons, or drag and drop). JPEG, PNG, WebP, TIFF, HEIC/HEIF.
- Any number of watermarks, each an **image** or **text** created in the app (any installed font the image engine can draw, bold/italic, color, soft shadow, auto-contrast).
- Per watermark: 9-point position, margin, X/Y offset, scale (% of photo width), rotation, opacity, recolor, tiling with gap.
- **Drag to place:** drag any watermark on the preview to put it exactly where you want (for example next to the action, away from crops). It snaps to the center and margin lines (hold Shift to turn snapping off), and arrow keys nudge it (Shift for bigger steps). Positions are saved per photo, stored as a fraction of the photo so they hold at any resolution, and the mark can never leave the photo. "Apply to all photos" reuses a position everywhere; "Reset this photo" goes back to the preset position. Tiled marks can't be dragged.
- Best-practice style presets (Signature corner, Proof center, Proof tiled) and inline tips on opacity, margin and size.
- Live preview that uses the same engine as export. Save, import and export presets as JSON.
- Output: same format and pixel size as the original, EXIF and color profile kept, originals never overwritten.
  - JPEG is re-saved at the quality and chroma subsampling estimated from the original's quantization tables (never below 85).
  - PNG stays lossless, WebP keeps lossless/lossy mode, TIFF uses LZW.
  - HEIC photos export as high-quality JPEG (q95, 4:4:4) because the image library cannot write HEIC. HEIC metadata is not carried over.
- Auto-update from GitHub Releases (checks at launch; Help > Check for Updates checks on demand).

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
`src/core` image engine (no Electron), `src/main` Electron main process, `src/renderer` UI, `mockup/` design mockup.

## Known limits
- 16-bit PNG/TIFF are processed as 8-bit.
- Text uses fonts installed on the machine; shared presets fall back to a generic font if one is missing.
