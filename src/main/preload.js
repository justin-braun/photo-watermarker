'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  pathForFile: (f) => webUtils.getPathForFile(f),
  addFiles: () => ipcRenderer.invoke('pick:files'),
  addFolder: () => ipcRenderer.invoke('pick:folder'),
  collect: (paths) => ipcRenderer.invoke('files:collect', paths),
  pickWatermark: () => ipcRenderer.invoke('pick:watermark'),
  pickOutput: () => ipcRenderer.invoke('pick:output'),
  inspect: (file) => ipcRenderer.invoke('file:inspect', file),
  preview: (file, watermarks, overrides) => ipcRenderer.invoke('preview', file, watermarks, overrides),
  startExport: (payload) => ipcRenderer.invoke('export:start', payload),
  cancelExport: () => ipcRenderer.invoke('export:cancel'),
  social: {
    preview: (file, settings, watermarks, opts) => ipcRenderer.invoke('social:preview', file, settings, watermarks, opts),
    export: (payload) => ipcRenderer.invoke('social:export', payload),
  },
  onProgress: (cb) => ipcRenderer.on('export:progress', (_e, p) => cb(p)),
  onMenu: (cb) => ipcRenderer.on('menu:command', (_e, id) => cb(id)),
  listFonts: () => ipcRenderer.invoke('fonts:list'),
  getState: () => ipcRenderer.invoke('state:get'),
  setState: (patch) => ipcRenderer.invoke('state:set', patch),
  presets: {
    list: () => ipcRenderer.invoke('presets:list'),
    save: (name, data) => ipcRenderer.invoke('presets:save', name, data),
    remove: (name) => ipcRenderer.invoke('presets:delete', name),
    importFile: () => ipcRenderer.invoke('presets:import'),
    exportFile: (name, data) => ipcRenderer.invoke('presets:export', name, data),
  },
  onUpdate: (cb) => ipcRenderer.on('update:ready', (_e, v) => cb(v)),
  installUpdate: () => ipcRenderer.invoke('update:install'),
});
