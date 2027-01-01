import type { Program } from '../playback/pjsk/types';

export class PjskNetworkError extends Error {
  constructor(url: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    const prefix = `Network error (${new URL(url).hostname}): `;
    super(reason.startsWith(prefix) ? reason : prefix + reason, { cause });
  }
}

export function pjskNetworkFailure(
  url: string,
  signal?: AbortSignal,
  file?: PjskFile,
) {
  return (cause: unknown): never => {
    signal?.throwIfAborted();
    // The native bridge enforces the same byte limit before WebView can
    // inspect the body. Report the file just as the streaming reader does.
    const code = (cause as { code?: string })?.code;
    if (file && code === 'SOURCE_TOO_LARGE')
      throw new PjskSourceChangedError(file);
    // Local storage errors and Android lifecycle cancellation also cross the
    // native fetch bridge. Switching networks cannot resolve those.
    if (
      code === 'ABORTED' ||
      (cause instanceof Error &&
        (cause.name === 'AbortError' ||
          /ENOSPC|EACCES|EROFS|Cannot read downloaded file/.test(
            cause.message,
          )))
    )
      throw cause;
    throw new PjskNetworkError(url, cause);
  };
}

export class PjskSourceChangedError extends Error {
  constructor(file: PjskFile) {
    const name = file.sourceUrl?.split('/').at(-1) ?? 'media file';
    super(
      `PJSK download failed: ${name} no longer matches its expected size or checksum. Check for an updated chapter recipe.`,
    );
  }
}

export interface PjskFile {
  url: string;
  sourceUrl?: string | null;
  sha256: string | null;
  bytes: number;
  md5?: string;
}
export interface PjskRecipe {
  version: number;
  id: string;
  sourceScenarioId?: string;
  entry: { id: string; title: string; region: string; scenarioId: string };
  program: { url: string };
  text: { url: string };
  scenario: PjskFile & { sha256: string };
  media: Program['media'];
  models: {
    original: string;
    target: string;
    motions?: unknown;
    references?: Record<string, unknown>;
  }[];
  extraFiles?: PjskFile[];
  issueResolutions?: { kind: string; reference: string; locations: number[] }[];
}
