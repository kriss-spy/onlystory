import type { Episode } from '../model';
import { baDownloadById } from './ba-catalog';

export const BA_IMPORT_ID = 'ba-jp-11000';
export const isDynamicPjsk = (episode: Episode) =>
  episode.acquisition === 'pjsk-live-v1' ||
  episode.dynamicSource?.kind === 'pjsk-live';
export const isDynamicBa = (episode: Episode) =>
  episode.acquisition === 'ba-live-v1' ||
  episode.dynamicSource?.kind === 'ba-live' ||
  episode.dynamicSource?.kind === 'ba-local';
export const isDynamicGfl1 = (episode: Episode) =>
  episode.game === 'gfl1' &&
  (episode.acquisition === 'gfl1-live-v1' ||
    episode.dynamicSource?.kind === 'gfl1-live' ||
    episode.content?.format === 'gfl1-story-v1');
export const isBaImport = (episode: Episode) =>
  episode.id === BA_IMPORT_ID ||
  baDownloadById.has(episode.id) ||
  isDynamicBa(episode);
export const hasOnlineSource = (episode: Episode) =>
  isBaImport(episode) || isDynamicGfl1(episode) || !!episode.acquisition;

// Only add a story after verifying that its remaining blocker needs new reverse
// engineering. The current GFL audits establish source/implementation gaps only.
const reverseEngineeringBlockers = new Set<string>();
export const needsFurtherReverseEngineering = (episode: Episode) =>
  reverseEngineeringBlockers.has(episode.id) && !hasOnlineSource(episode);

export type DesktopPreparedOriginal =
  | {
      kind: 'url';
      url: string;
      bytes: number;
      sha256: string;
      crc?: string;
      verified: true;
    }
  | {
      kind: 'bytes';
      bytes: Uint8Array<ArrayBuffer>;
      sha256: string;
      crc?: string;
      verified: true;
    };

export interface DesktopCatalogAssetSpec {
  url: string;
  bytes: number;
  crc?: string | number;
  sha256?: string;
  sha1?: string;
  md5?: string;
  filename?: string;
  maxBytes?: number;
}

export interface DesktopAllowlistedFetchResult {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: string;
  status: number;
}

export interface SourceFetchOptions {
  maxBytes?: number;
  // Android runs this in the WebView before accepting a direct or mirrored
  // file. Neither the callback nor the AbortSignal crosses the native bridge.
  signal?: AbortSignal | null;
  validate?: (
    bytes: Uint8Array<ArrayBuffer>,
    isMirror: boolean,
    pinnedVersion?: string,
  ) => void | Promise<void>;
}

export interface DesktopBaCatalogExtractionRequest {
  spec: DesktopCatalogAssetSpec;
  region: 'jp' | 'gl' | 'cn';
  keyCandidates: string[];
  allowRemoteKey: boolean;
  schema: unknown;
  allowShiftProbe: boolean;
  existingGroups?: number[];
  refreshMediaTables?: boolean;
}

export interface DesktopBaCatalogExtractionResult {
  groupRows: [number, Record<string, any>[]][];
  allGroupIds: number[];
  characters: Record<string, any>[];
  localizeEntries: [number, string][];
  captionEnglish?: Record<number, string>;
  modes: Record<string, any>[];
  eventSeasons: Record<string, any>[];
  eventScenarios: Record<string, any>[];
  eventPairs?: [number, number][];
  videos?: Record<string, any>[];
  backgrounds: Record<string, any>[];
  bgm: Record<string, any>[];
  transitions: Record<string, any>[];
  totalGroupsInDb: number;
}

declare global {
  interface Window {
    onlystoryDesktop?: {
      platform: 'win32' | 'darwin' | 'linux' | 'android';
      mediaCache?: Cache;
      updater?: {
        kind: 'linux' | 'setup' | 'portable';
        download: (
          tag: string,
          channel: 'stable' | 'prerelease',
          progress: (percent: number) => void,
        ) => Promise<void>;
        cancel: () => void;
        install: () => Promise<boolean>;
      };
      readOriginal: (id: number) => Promise<Uint8Array<ArrayBuffer>>;
      prepareOriginal?: (id: number) => Promise<DesktopPreparedOriginal>;
      fetchAllowlisted?: (
        url: string,
        options?: SourceFetchOptions,
      ) => Promise<DesktopAllowlistedFetchResult>;
      prepareCatalogAsset?: (
        spec: DesktopCatalogAssetSpec,
      ) => Promise<DesktopPreparedOriginal>;
      readCatalogAsset?: (
        spec: DesktopCatalogAssetSpec,
      ) => Promise<Uint8Array<ArrayBuffer>>;
      downloadBaRussian?: (
        version?: string,
      ) => Promise<Uint8Array<ArrayBuffer>>;
      extractBaCatalog?: (
        request: DesktopBaCatalogExtractionRequest,
      ) => Promise<DesktopBaCatalogExtractionResult>;
      cancelDownloads: () => Promise<void>;
      convertMedia?: (
        id: string,
        inputs: Uint8Array<ArrayBuffer>[],
      ) => Promise<Uint8Array<ArrayBuffer>>;
      convertBaVisual?: (
        bytes: Uint8Array<ArrayBuffer>,
      ) => Promise<Uint8Array<ArrayBuffer>>;
      convertAudio?: (
        format: 'hca' | 'adx',
        bytes: Uint8Array<ArrayBuffer>,
      ) => Promise<Uint8Array<ArrayBuffer>>;
    };
  }
}
