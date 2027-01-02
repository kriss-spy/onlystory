// Injected by the test APK. Native HTTP and external WebView traffic are blocked.
async function runStoryTest(id, marker) {
  const state = (window.storyTest = {});
  const $ = (selector) => document.querySelector(selector);

  function navigate(path) {
    history.pushState(
      { idx: (history.state?.idx ?? 0) + 1, key: crypto.randomUUID() },
      '',
      path,
    );
    window.dispatchEvent(
      new PopStateEvent('popstate', { state: history.state }),
    );
  }

  async function wait(step, read) {
    state.step = step;
    for (let i = 0; i < 600; i++) {
      const value = read();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error('Timed out. ' + ($('[role=alert]')?.textContent ?? ''));
  }

  try {
    state.step = 'test native media storage';
    const bridge = window.onlystoryDesktop;
    if (bridge?.platform !== 'android') throw Error('Android bridge missing');
    const cache = bridge.mediaCache;
    const path = '/private/test-' + crypto.randomUUID() + '.bin';
    // Cross the native 192 KiB chunk boundary, then read across it via WebView.
    const bytes = Uint8Array.from({ length: 196612 }, (_, i) => i % 251);
    try {
      await cache.put(path, new Response(bytes));
      const stored = new Uint8Array(
        await (await cache.match(path)).arrayBuffer(),
      );
      if (
        stored.length !== bytes.length ||
        !stored.every((x, i) => x === bytes[i])
      )
        throw Error('Native cache round-trip failed');
      for (const [spec, start, end] of [
        ['0-3', 0, 3],
        ['1-3', 1, 3],
        ['196606-196609', 196606, 196609],
        ['196608-', 196608, bytes.length - 1],
        ['-5', bytes.length - 5, bytes.length - 1],
        ['196611-196620', bytes.length - 1, bytes.length - 1],
      ]) {
        state.step = 'WebView range ' + spec;
        const range = await fetch(path, {
          headers: { Range: 'bytes=' + spec },
        });
        const slice = new Uint8Array(await range.arrayBuffer());
        if (
          range.status !== 206 ||
          range.headers.get('Content-Range') !==
            `bytes ${start}-${end}/${bytes.length}` ||
          range.headers.get('Content-Length') !== String(end - start + 1) ||
          slice.length !== end - start + 1 ||
          !slice.every((x, i) => x === bytes[i + start])
        )
          throw Error('WebView range read failed, HTTP ' + range.status);
      }
    } finally {
      await cache.delete(path);
    }
    if (await cache.match(path)) throw Error('Removed file still visible');

    navigate('/games/gfl2');
    await wait('GFL2 availability', () =>
      $('main')?.textContent.includes('GFL2 is unavailable on Android'),
    );
    navigate('/downloads/' + id);
    const button = () => $('.acquisition-card button.primary-button');
    const alert = () => $('.acquisition-card [role=alert]')?.innerText;
    const download = await wait('open Project SEKAI main story', button);

    // Each file fails once transiently and then exceeds its recipe limit.
    // Keep the real recipe, native cache checks and import workers in use.
    const attempts = new Map();
    const cap = window.Capacitor;
    const native = cap.nativePromise;
    try {
      cap.nativePromise = async (plugin, method, options) => {
        if (
          plugin !== 'Onlystory' ||
          method !== 'fetchAllowlisted' ||
          !options.url.startsWith('https://storage.sekai.best/')
        )
          return native(plugin, method, options);
        const count = (attempts.get(options.url) ?? 0) + 1;
        attempts.set(options.url, count);
        const code = count === 1 ? 'TRANSIENT_NETWORK' : 'SOURCE_TOO_LARGE';
        throw Object.assign(new Error('Simulated transfer failure'), { code });
      };
      download.click();
      await wait('retry transient failure and name the changed file', () => {
        const message = alert();
        return (
          message?.includes('no longer matches') &&
          !message.includes('VPN') &&
          [...attempts].some(
            ([url, count]) =>
              count === 2 && message.includes(url.split('/').at(-1)),
          )
        );
      });
    } finally {
      cap.nativePromise = native;
    }

    const retry = await wait(
      'offer manual retry',
      () => button()?.innerText.includes('Retry') && button(),
    );
    retry.click();
    await wait('show native offline error', () => {
      const message = alert();
      return (
        message?.includes('storage.sekai.best') &&
        message.includes('Offline test') &&
        message.includes('VPN')
      );
    });
    if (
      JSON.parse(localStorage.getItem('onlystory.v1') || '{}').installed?.[id]
    )
      throw Error('Failed import marked installed');
    if (typeof checkGfl1Storage === 'function')
      await checkGfl1Storage(navigate, wait, button, alert);
    state.step = 'native storage and recovery verified';
    state.passage = marker; // End the offline harness without claiming playback.
  } catch (error) {
    state.failure = state.step + ' — ' + error.message;
  }
}
