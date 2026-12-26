/* Build placeholders are replaced by pwa-plugin.mjs. */
const VERSION = __SHELL_VERSION__;
const FINGERPRINTS = __SHELL_FILES__;
const SHELL_PREFIX = 'onlystory.shell.';
const SHELL_CACHE = SHELL_PREFIX + 'v2.' + VERSION;
const SHELL_HISTORY = 'onlystory.shell-history';
const MEDIA_CACHE = 'onlystory.media.v1';
// The desktop loopback server already serves the whole app from disk.
// Its worker is needed only for downloaded media under /private/.
const desktop = self.location.search === '?desktop';
const shellFiles = new Set(desktop ? [] : Object.keys(FINGERPRINTS));

function shellRequest(url) {
  return new Request(url, {
    cache: 'reload',
    integrity: 'sha256-' + FINGERPRINTS[url],
  });
}

async function reuse(previous, cache, url) {
  const response = await previous.match(url);
  if (!response?.ok) return false;
  // Check the actual bytes, including on upgrades from a pre-fingerprint build.
  const bytes = await response.clone().arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  if (
    btoa(String.fromCharCode(...new Uint8Array(digest))) !== FINGERPRINTS[url]
  )
    return false;
  await cache.put(url, response);
  return true;
}

async function shellNames() {
  return (await caches.keys()).filter((key) => key.startsWith(SHELL_PREFIX));
}

// Creation order can include abandoned installs or a superseded waiting worker.
// Only activation changes which two builds are visible to clients.
async function shellHistory() {
  const record = await caches.match('/sw.js', { cacheName: SHELL_HISTORY });
  if (record) return record.json();
  // Older builds kept their active shell last and had no history record.
  const legacy = (await shellNames()).filter(
    (key) => !key.startsWith(SHELL_PREFIX + 'v2.'),
  );
  return { active: legacy.at(-1) };
}

// controllerchange can fire before the activate handler finishes saving history.
async function previousShell() {
  const { active, previous } = await shellHistory();
  return active === SHELL_CACHE ? previous : active;
}

async function installShell() {
  const { active, previous } = await shellHistory();
  const cache = await caches.open(SHELL_CACHE);
  try {
    const files = [...shellFiles];
    if (!active || !(await caches.has(active))) {
      await cache.addAll(files.map(shellRequest));
      return;
    }

    // A deployment must still serve the entry point, manifest and install icons.
    const required = [];
    const pending = [];
    for (const url of files) {
      if (/^\/(assets|vendor|catalog-art|demo)\//.test(url)) pending.push(url);
      else required.push(shellRequest(url));
    }
    await cache.addAll(required);

    const source = await caches.open(active);
    const missing = [];
    // Bound memory while reading and copying large playback runtimes.
    while (pending.length) {
      await Promise.all(
        pending.splice(0, 12).map(async (url) => {
          if (!(await reuse(source, cache, url)))
            missing.push(shellRequest(url));
        }),
      );
    }
    if (missing.length) await cache.addAll(missing);
  } catch (error) {
    // Rollbacks may target a complete shell still serving older clients.
    if (SHELL_CACHE !== active && SHELL_CACHE !== previous)
      await caches.delete(SHELL_CACHE);
    throw error;
  }
}

self.addEventListener('install', (event) => {
  if (desktop) {
    event.waitUntil(self.skipWaiting());
    return;
  }
  event.waitUntil(installShell());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      if (desktop) await self.clients.claim();
      const shells = await shellNames();
      let previous;
      if (desktop) await caches.delete(SHELL_HISTORY);
      else {
        previous = await previousShell();
        const cache = await caches.open(SHELL_HISTORY);
        await cache.put(
          '/sw.js',
          Response.json({ active: SHELL_CACHE, previous }),
        );
      }
      await Promise.all(
        shells
          .filter((key) => key !== SHELL_CACHE && key !== previous)
          .map((key) => caches.delete(key)),
      );
      if (!desktop) await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'ACTIVATE_UPDATE')
    event.waitUntil(self.skipWaiting());
  else if (event.data?.type === 'CLAIM_CLIENTS')
    event.waitUntil(self.clients.claim());
});

async function downloaded(request, pathname) {
  if (!(await caches.has(MEDIA_CACHE))) return undefined;
  const cache = await caches.open(MEDIA_CACHE);
  let response = await cache.match(request.url);
  if (!response) {
    const index = await cache.match('/private/shared/index.json');
    const target = index && (await index.json()).aliases?.[pathname];
    if (target) response = await cache.match(target);
  }
  if (!response) return undefined;
  const range = request.headers.get('range');
  if (!range) return response;
  // Cached movies need the same byte-range semantics as the library host.
  const blob = await response.blob();
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  let start = 0;
  let end = blob.size - 1;
  if (match && (match[1] || match[2])) {
    if (!match[1]) start = Math.max(0, blob.size - Number(match[2]));
    else {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    }
  }
  if (
    !match ||
    (!match[1] && !match[2]) ||
    start > end ||
    start >= blob.size ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end)
  ) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${blob.size}` },
    });
  }
  const headers = new Headers(response.headers);
  headers.set('Content-Range', `bytes ${start}-${end}/${blob.size}`);
  headers.set('Content-Length', String(end - start + 1));
  headers.set('Accept-Ranges', 'bytes');
  return new Response(blob.slice(start, end + 1), { status: 206, headers });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/private/')) {
    // The client refreshes the alias inventory at startup. Let it see new
    // imports online, while retaining the installed inventory offline.
    if (url.pathname === '/private/shared/index.json') {
      event.respondWith(
        fetch(request).catch(
          async () =>
            (await downloaded(request, url.pathname)) ?? Response.error(),
        ),
      );
      return;
    }
    event.respondWith(
      downloaded(request, url.pathname).then(
        (cached) => cached ?? fetch(request),
      ),
    );
  } else if (desktop) {
    return;
  } else if (
    request.mode === 'navigate' &&
    /^\/(?:$|library\/?$|bookmarks\/?$|manage\/?$|lab\/?$|(?:games|read|downloads)(?:\/|$))/.test(
      url.pathname,
    )
  ) {
    event.respondWith(
      caches
        .open(SHELL_CACHE)
        .then(
          async (cache) => (await cache.match('/index.html')) ?? fetch(request),
        ),
    );
  } else if (
    shellFiles.has(url.pathname) ||
    url.pathname.startsWith('/assets/')
  ) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const current = await cache.match(url.pathname);
        if (current) return current;
        // Other windows can still request the previous build's lazy chunks.
        if (url.pathname.startsWith('/assets/')) {
          const previous = await previousShell();
          if (previous) {
            const response = await caches.match(url.pathname, {
              cacheName: previous,
            });
            if (response) return response;
          }
        }
        return fetch(request);
      })(),
    );
  }
});
