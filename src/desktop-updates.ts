import { version } from '../desktop/package.json';
import { compareVersions, parseVersion } from '../desktop/release-version.mjs';

export type UpdateChannel = 'stable' | 'prerelease';
export const desktopVersion = version;
export const releasesUrl = 'https://github.com/kriss-spy/onlystory/releases';
const releasesApi = 'https://api.github.com/repos/kriss-spy/onlystory/releases';
export const AUTO_UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const PROMPTED_STORAGE_KEY = 'onlystory.desktop-update.prompted.v1';

function publishedRelease(value: unknown) {
  if (!value || typeof value !== 'object') return;
  const release = value as Record<string, unknown>;
  const tag = release.tag_name;
  if (
    typeof tag !== 'string' ||
    (release.draft !== undefined && release.draft !== false) ||
    (release.prerelease !== undefined &&
      typeof release.prerelease !== 'boolean') ||
    release.published_at === null
  )
    return;
  let prerelease: boolean;
  try {
    prerelease =
      parseVersion(tag).prerelease.length > 0 || release.prerelease === true;
  } catch {
    // Unrelated or malformed tags must not hide valid releases in the list.
    return;
  }
  const assets: string[] = [];
  if (Array.isArray(release.assets)) {
    for (const asset of release.assets)
      if (asset?.state === 'uploaded' && typeof asset.name === 'string')
        assets.push(asset.name);
  }
  return {
    tag,
    version: tag.replace(/^v/, ''),
    prerelease,
    releaseUrl: releasesUrl + '/tag/' + encodeURIComponent(tag),
    assets,
  };
}

export type DesktopRelease = NonNullable<
  ReturnType<typeof publishedRelease>
> & {
  available: boolean;
};

export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'failed'
  | 'checked'
  | 'downloading'
  | 'canceling'
  | 'downloadFailed'
  | 'ready'
  | 'installing'
  | 'installFailed';

export interface DesktopUpdateState {
  channel: UpdateChannel;
  release?: DesktopRelease;
  status: DesktopUpdateStatus;
  percent?: number;
}

export async function checkDesktopUpdate(
  current = desktopVersion,
  channel: UpdateChannel = 'stable',
): Promise<DesktopRelease> {
  const includePreviews = channel === 'prerelease';
  const signal = AbortSignal.timeout(10_000);
  let latest: ReturnType<typeof publishedRelease>;
  // GitHub lists releases by date. A stable hotfix can appear ahead of a
  // higher preview, so compare versions across pages on the preview channel.
  for (let page = 1; ; page++) {
    const path = includePreviews
      ? '?per_page=100' + (page > 1 ? '&page=' + page : '')
      : '/latest';
    const response = await fetch(releasesApi + path, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    });
    if (!response.ok) throw Error('GitHub release check failed');
    const body: unknown = await response.json();
    const releases = includePreviews ? body : [body];
    if (!Array.isArray(releases)) throw Error('Expected a release list');
    for (const item of releases) {
      const candidate = publishedRelease(item);
      if (!candidate || (candidate.prerelease && !includePreviews)) continue;
      if (!latest || compareVersions(candidate.tag, latest.tag) > 0)
        latest = candidate;
    }
    // Only use the relation as a signal. Never follow a response-supplied URL.
    if (
      !includePreviews ||
      !/rel="next"/.test(response.headers.get('link') ?? '')
    )
      break;
  }
  if (!latest) throw Error('No published release for this channel');
  return {
    ...latest,
    available:
      compareVersions(latest.tag, current) > 0 &&
      (globalThis.window?.onlystoryDesktop?.platform !== 'android' ||
        latest.assets.includes(`Onlystory-${latest.version}-android.apk`)),
  };
}

// Shared desktop update state so Settings and the global Shell header/prompt stay in sync.
let state: DesktopUpdateState = { channel: 'stable', status: 'idle' };
const listeners = new Set<() => void>();
const lastCheckedAt: Partial<Record<UpdateChannel, number>> = {};
let activeCheck: {
  seq: number;
  channel: UpdateChannel;
  promise: Promise<DesktopRelease | null>;
} | null = null;
let checkSeq = 0;

function publish(next: DesktopUpdateState) {
  state = next;
  for (const listener of listeners) listener();
}

export const desktopUpdateSnapshot = () => state;

export function subscribeDesktopUpdate(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setDesktopUpdateChannel(channel: UpdateChannel) {
  checkSeq++;
  activeCheck = null;
  if (typeof window !== 'undefined') window.onlystoryDesktop?.updater?.cancel();
  publish({ channel, status: 'idle' });
}

export function hasPromptedDesktopUpdate(tag: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(PROMPTED_STORAGE_KEY) === tag;
  } catch {
    return false;
  }
}

export function markDesktopUpdatePrompted(tag: string): void {
  try {
    if (typeof localStorage !== 'undefined')
      localStorage.setItem(PROMPTED_STORAGE_KEY, tag);
  } catch {
    // Ignore storage quota / privacy errors.
  }
}

export async function runDesktopUpdateCheck(
  channel: UpdateChannel = 'stable',
  options: {
    silent?: boolean;
    force?: boolean;
    current?: string;
    now?: () => number;
    isOnline?: () => boolean;
  } = {},
): Promise<DesktopRelease | null> {
  const silent = options.silent === true;
  const now = options.now ?? Date.now;
  const isOnline =
    options.isOnline ??
    (() =>
      typeof navigator === 'undefined' ? true : navigator.onLine !== false);

  if (silent) {
    if (!isOnline()) return null;
    if (
      state.channel === channel &&
      ['downloading', 'canceling', 'ready', 'installing'].includes(state.status)
    )
      return state.release ?? null;
    const prev = lastCheckedAt[channel];
    if (
      !options.force &&
      prev !== undefined &&
      now() - prev < AUTO_UPDATE_CHECK_INTERVAL_MS
    )
      return state.channel === channel ? (state.release ?? null) : null;
    if (activeCheck && activeCheck.channel === channel)
      return activeCheck.promise;
  } else {
    if (typeof window !== 'undefined')
      window.onlystoryDesktop?.updater?.cancel();
    publish({ channel, status: 'checking' });
  }

  const seq = ++checkSeq;
  const promise = (async () => {
    try {
      const next = await checkDesktopUpdate(
        options.current ?? desktopVersion,
        channel,
      );
      lastCheckedAt[channel] = now();
      if (seq !== checkSeq) return null;
      if (
        silent &&
        state.channel === channel &&
        ['downloading', 'canceling', 'ready', 'installing'].includes(
          state.status,
        )
      )
        return state.release ?? null;
      publish({ channel, status: 'checked', release: next });
      return next;
    } catch {
      if (seq !== checkSeq) return null;
      if (!silent) publish({ channel, status: 'failed' });
      return null;
    } finally {
      if (activeCheck?.seq === seq) activeCheck = null;
    }
  })();
  activeCheck = { seq, channel, promise };
  return promise;
}

export async function downloadDesktopUpdate(channel: UpdateChannel) {
  const updater =
    typeof window !== 'undefined'
      ? window.onlystoryDesktop?.updater
      : undefined;
  const release = state.channel === channel ? state.release : undefined;
  if (!updater || !release) return;
  publish({ channel, release, status: 'downloading', percent: 0 });
  try {
    await updater.download(release.tag, channel, (percent) => {
      if (state.status === 'downloading')
        publish({ channel, release, status: 'downloading', percent });
    });
    publish({
      channel,
      release,
      status: state.status === 'canceling' ? 'checked' : 'ready',
    });
  } catch {
    publish({
      channel,
      release,
      status: state.status === 'canceling' ? 'checked' : 'downloadFailed',
    });
  }
}

export function cancelDesktopUpdateDownload() {
  if (state.status !== 'downloading') return;
  publish({ ...state, status: 'canceling' });
  if (typeof window !== 'undefined') window.onlystoryDesktop?.updater?.cancel();
}

export async function installDesktopUpdate(downloading: boolean) {
  const updater =
    typeof window !== 'undefined'
      ? window.onlystoryDesktop?.updater
      : undefined;
  const { channel, release } = state;
  if (!updater || !release || downloading) return;
  publish({ channel, release, status: 'installing' });
  try {
    if (!(await updater.install()))
      publish({ channel, release, status: 'ready' });
  } catch {
    publish({ channel, release, status: 'installFailed' });
  }
}

export interface ScheduleDesktopUpdateCheckOptions {
  channel: UpdateChannel;
  enabled?: boolean;
  delayMs?: number;
  allowInBrowserTest?: boolean;
  isDesktop?: () => boolean;
  isBrowserTest?: () => boolean;
  isOnline?: () => boolean;
  now?: () => number;
}

export function scheduleDesktopUpdateCheck(
  options: ScheduleDesktopUpdateCheckOptions,
): () => void {
  if (options.enabled === false) return () => {};
  const isDesktop =
    options.isDesktop ??
    (() => typeof window !== 'undefined' && !!window.onlystoryDesktop);
  const isBrowserTest =
    options.isBrowserTest ?? (() => import.meta.env.MODE === 'browser-test');
  if (!isDesktop()) return () => {};
  if (isBrowserTest() && !options.allowInBrowserTest) return () => {};

  let canceled = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let idleId: number | null = null;

  const trigger = () => {
    timerId = null;
    idleId = null;
    if (canceled) return;
    void runDesktopUpdateCheck(options.channel, {
      silent: true,
      isOnline: options.isOnline,
      now: options.now,
    });
  };

  if (typeof options.delayMs === 'number' && options.delayMs >= 0) {
    timerId = setTimeout(trigger, options.delayMs);
  } else if (
    typeof window !== 'undefined' &&
    typeof window.requestIdleCallback === 'function'
  ) {
    idleId = window.requestIdleCallback(trigger, { timeout: 4000 });
  } else {
    timerId = setTimeout(trigger, 1500);
  }

  const checkWhenVisible = () => {
    if (
      !canceled &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible'
    )
      trigger();
  };
  if (typeof window !== 'undefined') window.addEventListener('online', trigger);
  if (typeof document !== 'undefined')
    document.addEventListener('visibilitychange', checkWhenVisible);

  return () => {
    canceled = true;
    if (timerId !== null) clearTimeout(timerId);
    if (
      idleId !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelIdleCallback === 'function'
    )
      window.cancelIdleCallback(idleId);
    if (typeof window !== 'undefined')
      window.removeEventListener('online', trigger);
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', checkWhenVisible);
  };
}

export function resetDesktopUpdatesForTests() {
  checkSeq++;
  activeCheck = null;
  delete lastCheckedAt.stable;
  delete lastCheckedAt.prerelease;
  state = { channel: 'stable', status: 'idle' };
  for (const listener of listeners) listener();
}
