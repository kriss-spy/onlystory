const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('onlystoryDesktop', {
  platform: process.platform,
  readOriginal: (id) => ipcRenderer.invoke('onlystory:original', id),
  prepareOriginal: (id) => ipcRenderer.invoke('onlystory:prepare-original', id),
  fetchAllowlisted: (url, options) =>
    ipcRenderer.invoke('onlystory:fetch-allowlisted', url, options),
  prepareCatalogAsset: (spec) =>
    ipcRenderer.invoke('onlystory:prepare-catalog-asset', spec),
  readCatalogAsset: (spec) =>
    ipcRenderer.invoke('onlystory:read-catalog-asset', spec),
  convertMedia: (id, inputs) =>
    ipcRenderer.invoke('onlystory:convert', id, inputs),
  convertAudio: (format, bytes) =>
    ipcRenderer.invoke('onlystory:convert-audio', format, bytes),
  cancelDownloads: () => ipcRenderer.invoke('onlystory:cancel'),
});
