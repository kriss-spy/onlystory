import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function offlineSetup() {
  vi.stubEnv('PROD', true);
  vi.stubGlobal('window', { isSecureContext: true });
  const registration = Object.assign(new EventTarget(), {
    installing: Object.assign(new EventTarget(), { state: 'installing' }),
    active: null,
  });
  const serviceWorker = Object.assign(new EventTarget(), {
    register: vi.fn().mockResolvedValue(registration),
    controller: null as object | null,
  });
  vi.stubGlobal('navigator', { serviceWorker });
  const app = await import('./pwa');
  await app.prepareOfflineApp();
  return { ...app, serviceWorker, registration };
}

it('only announces a waiting worker when replacing an active app', async () => {
  const { registration, appSnapshot } = await offlineSetup();
  const worker = registration.installing;
  Object.assign(registration, { waiting: worker, installing: null });
  worker.state = 'installed';
  worker.dispatchEvent(new Event('statechange'));
  expect(appSnapshot().updateReady).toBe(false);

  Object.assign(registration, { active: {} });
  worker.dispatchEvent(new Event('statechange'));
  expect(appSnapshot().updateReady).toBe(true);
});

it('keeps waiting for a slow web install, then resumes on actual control', async () => {
  vi.useFakeTimers();
  const { waitForOfflinePlayback, serviceWorker } = await offlineSetup();
  expect(serviceWorker.register).toHaveBeenCalledWith(
    '/sw.js',
    expect.anything(),
  );
  const ready = waitForOfflinePlayback(new AbortController().signal);
  const finished = vi.fn();
  const result = ready.then(finished);
  await vi.advanceTimersByTimeAsync(31000);
  expect(finished).not.toHaveBeenCalled();
  serviceWorker.controller = {};
  serviceWorker.dispatchEvent(new Event('controllerchange'));
  await result;
  expect(finished).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('reports an unsuccessful install promptly and retries setup with the next import', async () => {
  const { waitForOfflinePlayback, registration, serviceWorker } =
    await offlineSetup();
  const { signal } = new AbortController();
  const ready = waitForOfflinePlayback(signal);
  registration.installing.state = 'redundant';
  registration.installing.dispatchEvent(new Event('statechange'));
  await expect(ready).rejects.toThrow('Retry offline setup');
  const retry = waitForOfflinePlayback(signal);
  expect(serviceWorker.register).toHaveBeenCalledTimes(2);
  serviceWorker.controller = {};
  serviceWorker.dispatchEvent(new Event('controllerchange'));
  await retry;
});

it('cancels a pending import without canceling shared offline setup', async () => {
  const { waitForOfflinePlayback, serviceWorker } = await offlineSetup();
  const first = new AbortController();
  const a = waitForOfflinePlayback(first.signal);
  const b = waitForOfflinePlayback(new AbortController().signal);
  first.abort();
  await expect(a).rejects.toMatchObject({ name: 'AbortError' });
  serviceWorker.controller = {};
  serviceWorker.dispatchEvent(new Event('controllerchange'));
  await b;
});

it('ends a stalled setup with a recovery step and removes its listeners', async () => {
  vi.useFakeTimers();
  const { waitForOfflinePlayback, serviceWorker } = await offlineSetup();
  const remove = vi.spyOn(serviceWorker, 'removeEventListener');
  const outcome = expect(
    waitForOfflinePlayback(new AbortController().signal),
  ).rejects.toThrow('App installation');
  await vi.advanceTimersByTimeAsync(120_000);
  await outcome;
  expect(remove).toHaveBeenCalledWith('controllerchange', expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it('asks an already-active service worker to claim an uncontrolled page', async () => {
  const { waitForOfflinePlayback, registration, serviceWorker } =
    await offlineSetup();
  const postMessage = vi.fn(() => {
    serviceWorker.controller = {};
    serviceWorker.dispatchEvent(new Event('controllerchange'));
  });
  registration.installing = null as any;
  registration.active = { postMessage } as any;
  await waitForOfflinePlayback(new AbortController().signal);
  expect(postMessage).toHaveBeenCalledWith({ type: 'CLAIM_CLIENTS' });
});

it('activates a waiting desktop service worker immediately when uncontrolled', async () => {
  vi.stubEnv('PROD', true);
  vi.stubGlobal('window', {
    isSecureContext: true,
    onlystoryDesktop: { platform: 'win32' },
  });
  const postMessage = vi.fn();
  const registration = Object.assign(new EventTarget(), {
    installing: null,
    waiting: { postMessage },
    active: { postMessage: vi.fn() },
  });
  const serviceWorker = Object.assign(new EventTarget(), {
    register: vi.fn().mockResolvedValue(registration),
    controller: null as object | null,
  });
  vi.stubGlobal('navigator', { serviceWorker });
  const app = await import('./pwa');
  await app.prepareOfflineApp();
  postMessage.mockImplementation(() => {
    serviceWorker.controller = {};
    serviceWorker.dispatchEvent(new Event('controllerchange'));
  });
  await app.waitForOfflinePlayback(new AbortController().signal);
  expect(postMessage).toHaveBeenCalledWith({ type: 'ACTIVATE_UPDATE' });
});

it('fails fast with reload guidance when an active worker cannot claim a bypassed page', async () => {
  vi.useFakeTimers();
  const { waitForOfflinePlayback, registration } = await offlineSetup();
  const postMessage = vi.fn();
  registration.installing = null as any;
  registration.active = { postMessage } as any;
  const outcome = expect(
    waitForOfflinePlayback(new AbortController().signal),
  ).rejects.toThrow('Reload the app normally');
  await vi.advanceTimersByTimeAsync(5_000);
  await outcome;
  expect(postMessage).toHaveBeenCalledWith({ type: 'CLAIM_CLIENTS' });
  expect(vi.getTimerCount()).toBe(0);
});
