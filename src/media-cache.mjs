// Workers use Cache Storage for staging. Android publishes completed files
// through the main WebView's native storage bridge.
export function openMediaCache() {
  return globalThis.window?.onlystoryDesktop?.mediaCache
    ? Promise.resolve(window.onlystoryDesktop.mediaCache)
    : caches.open('onlystory.media.v1');
}
