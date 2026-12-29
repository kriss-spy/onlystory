const { contextBridge, ipcRenderer } = require('electron');

const kind = process.argv
  .find((arg) => arg.startsWith('--onlystory-update-kind='))
  ?.split('=')[1];

function unwrapIpcError(error) {
  if (!(error instanceof Error) || typeof error.message !== 'string')
    return error;
  const match =
    /^Error invoking remote method '[^']+': (?:([A-Za-z]*Error): )?([\s\S]+)$/.exec(
      error.message,
    );
  if (!match) return error;
  const next = new Error(match[2]);
  if (match[1] && match[1] !== 'Error') next.name = match[1];
  return next;
}

async function invoke(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    throw unwrapIpcError(error);
  }
}

contextBridge.exposeInMainWorld('onlystoryDesktop', {
  platform: process.platform,
  updater: kind
    ? {
        kind,
        async download(tag, channel, progress) {
          const report = (_event, percent) => progress(percent);
          ipcRenderer.on('onlystory:update-progress', report);
          try {
            await invoke('onlystory:update-download', tag, channel);
          } finally {
            ipcRenderer.removeListener('onlystory:update-progress', report);
          }
        },
        cancel: () => {
          void invoke('onlystory:update-cancel').catch(() => {});
        },
        install: () => invoke('onlystory:update-install'),
      }
    : undefined,
  readOriginal: (id) => invoke('onlystory:original', id),
  prepareOriginal: (id) => invoke('onlystory:prepare-original', id),
  fetchAllowlisted: (url, options) =>
    invoke('onlystory:fetch-allowlisted', url, options),
  prepareCatalogAsset: (spec) =>
    invoke('onlystory:prepare-catalog-asset', spec),
  readCatalogAsset: (spec) => invoke('onlystory:read-catalog-asset', spec),
  downloadBaRussian: (version) =>
    invoke('onlystory:download-ba-russian', version),
  extractBaCatalog: (request) =>
    invoke('onlystory:extract-ba-catalog', request),
  convertMedia: (id, inputs) => invoke('onlystory:convert', id, inputs),
  convertBaVisual: (bytes) => invoke('onlystory:convert-ba-visual', bytes),
  convertAudio: (format, bytes) =>
    invoke('onlystory:convert-audio', format, bytes),
  cancelDownloads: () => invoke('onlystory:cancel'),
});
