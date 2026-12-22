const { contextBridge, ipcRenderer } = require('electron');

const kind = process.argv
  .find((arg) => arg.startsWith('--onlystory-update-kind='))
  ?.split('=')[1];

contextBridge.exposeInMainWorld('onlystoryDesktop', {
  platform: process.platform,
  updater: kind
    ? {
        kind,
        async download(tag, channel, progress) {
          const report = (_event, percent) => progress(percent);
          ipcRenderer.on('onlystory:update-progress', report);
          try {
            await ipcRenderer.invoke('onlystory:update-download', tag, channel);
          } finally {
            ipcRenderer.removeListener('onlystory:update-progress', report);
          }
        },
        cancel: () => {
          void ipcRenderer.invoke('onlystory:update-cancel').catch(() => {});
        },
        install: () => ipcRenderer.invoke('onlystory:update-install'),
      }
    : undefined,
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
