'use strict';
const { app, BrowserWindow, dialog, ipcMain, Menu, shell, nativeTheme, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const core = require('../core/render');
const social = require('../core/social');
const pkg = require('../../package.json');
const { usableFonts } = require('../core/watermark');

if (process.env.ELECTRON_USER_DATA) app.setPath('userData', process.env.ELECTRON_USER_DATA);
let win;
let cancelFlag = false;
const userFile = (n) => path.join(app.getPath('userData'), n);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };

const IMAGE_FILTER = { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff', 'heic', 'heif'] };

function createWindow() {
  const title = `Photo Watermarker ${app.getVersion()}`;
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 980, minHeight: 640, title,
    icon: path.join(__dirname, '../../build/icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17181b' : '#f3f2ef',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.on('page-title-updated', (e) => e.preventDefault()); // keep the version in the title bar
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

let fontList = null; // installed font families the image engine can draw, built once

function listFonts(sender) {
  // Chromium only lists local fonts during a user gesture, hence executeJavaScript(..., true).
  fontList = fontList || sender.executeJavaScript('window.queryLocalFonts().then((l) => l.map((f) => f.family))', true)
    .then(usableFonts)
    .catch(() => { fontList = null; return []; });
  return fontList;
}

/** Asks what to do about files an export would overwrite: 'replace', 'keep' both, or 'cancel'. */
async function askOverwrite(found) {
  if (!found.length) return 'replace';
  const names = found.slice(0, 5).map((f) => path.basename(f));
  if (found.length > 5) names.push(`and ${found.length - 5} more`);
  const many = found.length > 1;
  const r = await dialog.showMessageBox(win, {
    type: 'warning', title: 'Files already exist',
    message: many ? `${found.length} files already exist in the output folder` : 'A file already exists in the output folder',
    detail: `${names.join('\n')}\n\nKeep both saves the new ${many ? 'files with numbers' : 'file with a number'} added to the name.`,
    buttons: ['Replace', 'Keep both', 'Cancel'], defaultId: 1, cancelId: 2, noLink: true,
  });
  return ['replace', 'keep', 'cancel'][r.response];
}

function setupIpc() {
  ipcMain.handle('fonts:list', (e) => listFonts(e.sender));
  ipcMain.handle('pick:files', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [IMAGE_FILTER] });
    return r.canceled ? [] : core.collectImages(r.filePaths);
  });
  ipcMain.handle('pick:folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? [] : core.collectImages(r.filePaths, true);
  });
  ipcMain.handle('files:collect', (_e, paths) => core.collectImages(paths, true));
  ipcMain.handle('pick:watermark', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'webp', 'jpg', 'jpeg', 'tif', 'tiff', 'svg'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('pick:output', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('file:inspect', (_e, f) => core.inspect(f).catch((err) => ({ file: f, error: String(err.message || err) })));
  ipcMain.handle('preview', async (_e, f, wms, overrides) => {
    try { return await core.renderPreview(f, wms, overrides); } catch (err) { return { error: String(err.message || err) }; }
  });
  ipcMain.handle('export:start', async (_e, { files, watermarks, outDir, suffix, keepMetadata, overrides }) => {
    cancelFlag = false;
    const choice = await askOverwrite(core.existingOutputs(files, { outDir, suffix }));
    if (choice === 'cancel') return { canceled: true };
    return core.exportBatch(files, watermarks, { outDir, suffix, keepMetadata, overrides, keepBoth: choice === 'keep', concurrency: 2 },
      (p) => win && win.webContents.send('export:progress', p), () => cancelFlag);
  });
  ipcMain.handle('export:cancel', () => { cancelFlag = true; });

  ipcMain.handle('social:preview', async (_e, f, settings, wms, opts) => {
    try { return await social.renderSocialPreview(f, settings, wms, opts); } catch (err) { return { error: String(err.message || err) }; }
  });
  ipcMain.handle('social:export', async (_e, { files, watermarks, ...opts }) => {
    cancelFlag = false;
    const choice = await askOverwrite(await social.existingPosts(files, opts));
    if (choice === 'cancel') return { canceled: true };
    return social.exportSocialBatch(files, watermarks, { ...opts, keepBoth: choice === 'keep' },
      (p) => win && win.webContents.send('export:progress', p), () => cancelFlag);
  });

  ipcMain.handle('state:get', () => readJson(userFile('state.json'), {}));
  ipcMain.handle('state:set', (_e, patch) => { const s = { ...readJson(userFile('state.json'), {}), ...patch }; writeJson(userFile('state.json'), s); return s; });

  const presetsFile = () => userFile('presets.json');
  ipcMain.handle('presets:list', () => readJson(presetsFile(), {}));
  ipcMain.handle('presets:save', (_e, name, data) => { const p = readJson(presetsFile(), {}); p[name] = data; writeJson(presetsFile(), p); return p; });
  ipcMain.handle('presets:delete', (_e, name) => { const p = readJson(presetsFile(), {}); delete p[name]; writeJson(presetsFile(), p); return p; });
  ipcMain.handle('presets:export', async (_e, name, data) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: `${name || 'preset'}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (!r.canceled) fs.writeFileSync(r.filePath, JSON.stringify({ name, ...data }, null, 2));
    return !r.canceled;
  });
  ipcMain.handle('presets:import', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled) return null;
    const j = readJson(r.filePaths[0], null);
    return j && Array.isArray(j.watermarks) ? { name: j.name || path.basename(r.filePaths[0], '.json'), watermarks: j.watermarks } : { error: 'That file is not a watermark preset.' };
  });
}

let updater = null;       // electron-updater instance (packaged builds only)
let manualCheck = false;  // true while the user asked for a check, so results are shown in dialogs
let downloadedVersion = null;

function setupUpdater() {
  if (!app.isPackaged) return;
  try {
    const { autoUpdater } = require('electron-updater');
    updater = autoUpdater;
    autoUpdater.autoDownload = true;
    autoUpdater.on('update-available', (info) => {
      if (manualCheck) say('Update available', `Version ${info.version} is available and is downloading now. You will see a Restart and update button when it is ready.`);
    });
    autoUpdater.on('update-not-available', () => {
      if (manualCheck) say('You are up to date', `Photo Watermarker ${app.getVersion()} is the latest version.`);
      manualCheck = false;
    });
    autoUpdater.on('update-downloaded', (info) => {
      downloadedVersion = info.version;
      manualCheck = false;
      win && win.webContents.send('update:ready', info.version);
    });
    autoUpdater.on('error', (err) => {
      if (manualCheck) say('Could not check for updates', `${err && err.message ? err.message : err}\n\nCheck your internet connection and try again.`, 'error');
      manualCheck = false;
    });
    installUpdate = () => autoUpdater.quitAndInstall();
    autoUpdater.checkForUpdates().catch(() => {});
  } catch { /* updates are optional */ }
}

function say(title, message, type = 'info') {
  return dialog.showMessageBox(win || undefined, { type, title, message: title, detail: message, buttons: ['OK'] });
}

/** Help > About. */
async function showAbout() {
  const icon = nativeImage.createFromPath(path.join(__dirname, '../../build/icon.png'));
  const r = await dialog.showMessageBox(win || undefined, {
    type: 'info', title: 'About Photo Watermarker', message: 'Photo Watermarker',
    ...(icon.isEmpty() ? {} : { icon: icon.resize({ width: 64, height: 64 }) }),
    detail: [
      `Version ${app.getVersion()}`,
      '',
      'Batch watermarks photos with image and text watermarks, saving each one in its original format at matching quality, and formats them for Instagram and Facebook. Your originals are never overwritten.',
      '',
      'Copyright \u00a9 2026 Justin Braun. Released under the MIT License.',
      '',
      `Built with Electron ${process.versions.electron} and sharp ${require('sharp').versions.sharp}`,
    ].join('\n'),
    buttons: ['OK', 'Project Website'], defaultId: 0, cancelId: 0, noLink: true,
  });
  if (r.response === 1) shell.openExternal(pkg.homepage);
}

/** Help > Check for Updates. Reports the result in a dialog. */
async function checkForUpdatesManually() {
  if (!updater) {
    return say('Updates', app.isPackaged ? 'Updates are not available in this build.' : 'Updates are only available in installed copies of the app, not when running from source.');
  }
  if (downloadedVersion) {
    const r = await dialog.showMessageBox(win || undefined, { type: 'info', title: 'Update ready', message: 'Update ready', detail: `Version ${downloadedVersion} has been downloaded. Restart now to install it?`, buttons: ['Restart and update', 'Later'], defaultId: 0, cancelId: 1 });
    if (r.response === 0) installUpdate();
    return;
  }
  manualCheck = true;
  try { await updater.checkForUpdates(); } catch { /* the 'error' event reports it */ }
}
let installUpdate = () => {};
ipcMain.handle('update:install', () => installUpdate());

/** Menu items that do what a button in the window does; the renderer presses that button. */
function command(id, label, accelerator) {
  return { id, label, accelerator, click: () => { if (win && !win.isDestroyed()) win.webContents.send('menu:command', id); } };
}

function buildMenu() {
  const mac = process.platform === 'darwin';
  const line = { type: 'separator' };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: '&File', submenu: [
      command('addFiles', 'Add Files\u2026', 'CmdOrCtrl+O'),
      command('addFolder', 'Add Folder\u2026', 'CmdOrCtrl+Shift+O'),
      command('removeImg', 'Remove Selected Photo'),
      command('clearImgs', 'Clear All Photos'),
      line,
      command('presetImport', 'Import Preset\u2026'),
      command('presetSave', 'Save Preset', 'CmdOrCtrl+S'),
      command('presetExport', 'Export Preset\u2026'),
      line,
      command('browseOut', 'Choose Output Folder\u2026'),
      command('export', 'Export Photos', 'CmdOrCtrl+E'),
      line,
      mac ? { role: 'close' } : { role: 'quit', label: 'E&xit' },
    ] },
    { role: 'editMenu' },
    { label: '&View', submenu: [
      command('modeWatermark', 'Watermark', 'CmdOrCtrl+1'),
      command('modeSocial', 'Social', 'CmdOrCtrl+2'),
      line,
      { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom', label: 'Actual Size' },
      line,
      command('theme', 'Toggle Light/Dark Theme'),
      { role: 'togglefullscreen' },
    ] },
    { label: '&Tools', submenu: [
      command('addImage', 'Add Image Watermark\u2026', 'CmdOrCtrl+I'),
      command('addText', 'Add Text Watermark', 'CmdOrCtrl+T'),
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [
      { id: 'check-updates', label: 'Check for Updates\u2026', click: checkForUpdatesManually },
      line,
      { id: 'about', label: 'About Photo Watermarker', click: showAbout },
    ] },
  ]));
}

app.whenReady().then(() => {
  buildMenu();
  setupIpc();
  createWindow();
  setupUpdater();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
