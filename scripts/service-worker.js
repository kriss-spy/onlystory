/* Build placeholders are replaced by pwa-plugin.mjs. */
const VERSION = __SHELL_VERSION__;
const { fingerprints, licenses, entryHtml } = __SHELL_FILES__;
const SHELL_PREFIX = 'onlystory.shell.';
const VERSIONED_PREFIX = SHELL_PREFIX + 'verified.';
const SHELL_CACHE = VERSIONED_PREFIX + VERSION;
const PREVIOUS = '/.onlystory-previous';
const MEDIA_CACHE = 'onlystory.media.v1';
// The desktop loopback server already serves the whole app from disk.
// Its worker is needed only for downloaded media under /private/.
const desktop = self.location.search === '?desktop';
const shellFiles = new Set([
  '/index.html',
  ...Object.keys(fingerprints),
  ...Object.keys(licenses),
]);

const shellOptions = {
  cache: 'reload',
  headers: { 'Cache-Control': 'no-cache, no-transform' },
};

function shellRequest(url) {
  return new Request(url, {
    ...shellOptions,
    integrity: fingerprints[url].map((hash) => 'sha256-' + hash).join(' '),
  });
}

// Compare the complete page, allowing inter-tag whitespace changes and
// added scripts or comments. Only the build's original HTML is ever cached.
function matchesEntry(html) {
  if (html === entryHtml) return true;
  // Bound the comparison work on unrelated error pages.
  if (html.length > entryHtml.length + 65536) return false;
  const compact = (text) =>
    text.replaceAll('\r\n', '\n').replace(/>\s+</g, '><').trim();
  const expected = compact(entryHtml);
  // Preserve every original block in order. Removing or changing a build
  // script still leaves a mismatch, even if the host injects a beacon too.
  const page = compact(html).replace(
    /<!--.*?-->|<script(?=[\s>]).*?<\/script>/gis,
    (block) => (expected.includes(block) ? block : ''),
  );
  return compact(page) === expected;
}

async function cacheEntry(cache) {
  const response = await fetch('/index.html', {
    ...shellOptions,
    mode: 'same-origin',
  });
  if (
    response.status !== 200 ||
    !/^text\/html\s*(?:;|$)/i.test(response.headers.get('Content-Type')) ||
    !matchesEntry(await response.text())
  )
    throw Error('Launch page does not match the build');
  // Preserve host policy headers such as CSP, but not representation metadata
  // for a potentially compressed or modified response.
  const headers = new Headers(response.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  for (const name of [
    'Content-Encoding',
    'Content-Length',
    'ETag',
    'Content-Digest',
  ])
    headers.delete(name);
  await cache.put('/index.html', new Response(entryHtml, { headers }));
}

async function verifiedResponse(source, url) {
  try {
    const response = await source.match(url);
    if (response?.status !== 200 || response.redirected) return;
    const bytes = await response.clone().arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    if (
      fingerprints[url].includes(
        btoa(String.fromCharCode(...new Uint8Array(digest))),
      )
    )
      return response;
  } catch {
    // A corrupt or evicted body can fail during the read. Fetch with integrity.
  }
}

async function shellNames() {
  return (await caches.keys()).filter((key) => key.startsWith(SHELL_PREFIX));
}

// Only the active worker knows which shell is live when an update supersedes
// a waiting worker or rolls back to a previously installed build.
async function predecessors(shells) {
  const active = self.registration.active;
  if (!active || !shells.length) return [];
  const legacy = shells.filter((key) => !key.startsWith(VERSIONED_PREFIX));
  if (legacy.length !== shells.length) {
    const { port1, port2 } = new MessageChannel();
    const name = await new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(null), 5000);
      port1.onmessage = (event) => {
        clearTimeout(timeout);
        resolve(event.data);
      };
      active.postMessage({ type: 'SHELL_NAME' }, [port2]);
    });
    port1.close();
    if (name) return shells.includes(name) ? [name] : [];
    // Don't evict the last working build if a newer worker fails to respond.
    if (!legacy.length) throw Error('Active shell did not respond');
  }
  // A timeout cannot distinguish a legacy worker from a slow verified one.
  // Retain both for this activation. The next reply narrows the list again.
  return shells.filter((key) => key !== SHELL_CACHE).reverse();
}

async function installShell() {
  const shells = await shellNames();
  const previous = await predecessors(shells);
  const cache = await caches.open(SHELL_CACHE);
  // A rollback can target a cache still serving older windows.
  const existing = shells.includes(SHELL_CACHE)
    ? new Set((await cache.keys()).map((request) => request.url))
    : null;
  try {
    await cacheEntry(cache);
    const files = Object.keys(fingerprints);
    if (!previous.length) {
      await cache.addAll(files.map(shellRequest));
    } else {
      // The entry point, manifest and install icons must still be available.
      const required = [];
      const pending = [];
      for (const url of files) {
        if (/^\/(assets|vendor|catalog-art|demo)\//.test(url))
          pending.push(url);
        else required.push(shellRequest(url));
      }
      await cache.addAll(required);
      const source = await caches.open(previous[0]);
      const missing = [];
      // Bound memory while reading and copying large playback runtimes.
      while (pending.length) {
        // Wait for every write in this batch before cleaning up a failed copy.
        const copies = await Promise.allSettled(
          pending.splice(0, 12).map(async (url) => {
            const response = await verifiedResponse(source, url);
            if (response) await cache.put(url, response);
            else missing.push(shellRequest(url));
          }),
        );
        const failure = copies.find((copy) => copy.status === 'rejected');
        if (failure) throw failure.reason;
      }
      if (missing.length) await cache.addAll(missing);
    }
    for (const [url, text] of Object.entries(licenses))
      await cache.put(url, new Response(text));
    // Finish every write before installation succeeds, including the fallback
    // list. Activation and old-client fetches need no extra storage.
    await cache.put(PREVIOUS, Response.json(previous));
  } catch (error) {
    // Deleting a named cache alone can leave its bytes charged to quota
    // until the browser releases open handles. Free new entries before retry.
    await pruneShell(
      SHELL_CACHE,
      existing ? (request) => existing.has(request.url) : null,
    );
    throw error;
  }
}

async function previousShells(cacheName = SHELL_CACHE) {
  try {
    const record = await caches.match(PREVIOUS, { cacheName });
    const names = await record?.json();
    if (
      Array.isArray(names) &&
      names.every(
        (key) => typeof key === 'string' && key.startsWith(SHELL_PREFIX),
      )
    )
      return names;
  } catch {
    // Unreadable metadata must not authorize cache deletion.
  }
}

function isPreviousChunk(pathname) {
  return (
    !shellFiles.has(pathname) && /^\/assets\/.+\.(?:js|css)$/.test(pathname)
  );
}

// Once clients have switched, only previousChunk can read these caches.
// Preserve its completion markers and lazy chunks, even if several builds
// could have been active. Never trim a working shell during installation.
function keepPrevious(request) {
  const { pathname } = new URL(request.url);
  return (
    pathname === PREVIOUS ||
    pathname === '/index.html' ||
    isPreviousChunk(pathname)
  );
}

async function pruneShell(cacheName, keep) {
  try {
    const cache = await caches.open(cacheName);
    const discard = (await cache.keys()).filter((request) => !keep?.(request));
    await Promise.allSettled(discard.map((request) => cache.delete(request)));
  } finally {
    if (!keep) await caches.delete(cacheName);
  }
}

// Retention does not authorize serving an older page. Only lazy JS and CSS
// absent from the current build can fall back to a completed predecessor.
async function previousChunk(pathname) {
  const type = pathname.endsWith('.css')
    ? /^text\/css(?:;|$)/i
    : /^(?:text|application)\/(?:java|ecma)script(?:;|$)/i;
  for (const cacheName of (await previousShells()) ?? []) {
    const response = await caches.match(pathname, { cacheName });
    if (
      response?.status !== 200 ||
      !type.test(response.headers.get('Content-Type'))
    )
      continue;
    // Verified installs write their predecessor list last. Legacy installs
    // added the entire shell including index.html in a single addAll.
    const complete = cacheName.startsWith(VERSIONED_PREFIX)
      ? await previousShells(cacheName)
      : await caches.match('/index.html', { cacheName });
    if (complete) return response;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(desktop ? self.skipWaiting() : installShell());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      const previous = desktop ? [] : await previousShells();
      if (!previous) return;
      const shells = await shellNames();
      // Reclaiming space is best effort. The new shell is already complete.
      await Promise.allSettled(
        shells
          .filter((key) => key !== SHELL_CACHE)
          .map((key) =>
            pruneShell(key, previous.includes(key) ? keepPrevious : null),
          ),
      );
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SHELL_NAME')
    event.ports[0]?.postMessage(SHELL_CACHE);
  else if (event.data?.type === 'ACTIVATE_UPDATE')
    event.waitUntil(self.skipWaiting());
  else if (event.data?.type === 'CLAIM_CLIENTS')
    event.waitUntil(self.clients.claim());
});

// A direct miss must still observe index replacement or deletion by any window.
// Only migrateMediaCache writes a fresh revision with each index. Older entries
// have no reliable identity, so read them every time until the next migration.
let aliasIndex;
async function mediaAliases(cache) {
  const index = await cache.match('/private/shared/index.json');
  const revision = index?.headers.get('X-Onlystory-Index-Revision');
  if (revision && aliasIndex?.revision === revision) {
    // Only the headers were needed. Release the unused cache-backed stream.
    void index.body?.cancel().catch(() => {});
    return aliasIndex.aliases;
  }
  aliasIndex = undefined;
  if (!index) return;

  // Share concurrent reads, retaining only the aliases, not the object catalog.
  const aliases = index.json().then((data) => data.aliases);
  if (revision) aliasIndex = { revision, aliases };
  try {
    return await aliases;
  } catch (error) {
    if (aliasIndex?.aliases === aliases) aliasIndex = undefined;
    throw error;
  }
}

async function downloaded(request, pathname) {
  if (!(await caches.has(MEDIA_CACHE))) {
    aliasIndex = undefined;
    return undefined;
  }
  const cache = await caches.open(MEDIA_CACHE);
  let response = await cache.match(request.url);
  if (!response) {
    const target = (await mediaAliases(cache))?.[pathname];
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
        if (request.mode !== 'navigate' && isPreviousChunk(url.pathname)) {
          const previous = await previousChunk(url.pathname);
          if (previous) return previous;
        }
        return fetch(request);
      })(),
    );
  }
});
