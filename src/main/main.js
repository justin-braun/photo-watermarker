'use strict';
const { app, BrowserWindow, dialog, ipcMain, Menu, shell, nativeTheme } = require('electron');
const fs = require('fs');
const path = require('path');
const core = require('../core/render');

if (process.env.ELECTRON_USER_DATA) app.setPath('userData', process.env.ELECTRON_USER_DATA);
let win;
let cancelFlag = false;
const userFile = (n) => path.join(app.getPath('userData'), n);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };

const IMAGE_FILTER = { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff', 'heic', 'heif'] };

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 980, minHeight: 640, title: 'Photo Watermarker',
    icon: path.join(__dirname, '../../build/icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17181b' : '#f3f2ef',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

function setupIpc() {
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
    return core.exportBatch(files, watermarks, { outDir, suffix, keepMetadata, overrides, concurrency: 2 },
      (p) => win && win.webContents.send('export:progress', p), () => cancelFlag);
  });
  ipcMain.handle('export:cancel', () => { cancelFlag = true; });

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

function setupUpdater() {
  if (!app.isPackaged) return;
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.on('update-downloaded', (info) => win && win.webContents.send('update:ready', info.version));
    installUpdate = () => autoUpdater.quitAndInstall();
    autoUpdater.checkForUpdates().catch(() => {});
  } catch { /* updates are optional */ }
}
let installUpdate = () => {};
ipcMain.handle('update:install', () => installUpdate());

app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
  ]));
  setupIpc();
  createWindow();
  setupUpdater();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
