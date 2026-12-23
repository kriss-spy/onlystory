import bundledJpSchema from '../../scripts/ba-jp-schema-1.73.json';
import bundledGlSchema from '../../scripts/ba-gl-schema-1.93.json';
import { jpInfo, jpSnapshot } from './ba/catalog-metadata.mjs';

export type BaRegion = 'jp' | 'gl';

export interface BaSchemaFieldDescriptor {
  index: number;
  cs_type: string;
  is_vector: boolean;
  [key: string]: unknown;
}

export interface BaSchemaType {
  metadata?: Record<string, unknown>;
  fields: {
    name: string;
    field: BaSchemaFieldDescriptor;
    annotation: string;
  }[];
}

export interface BaSchemaEnum {
  metadata: { underlying_type: string; [key: string]: unknown };
  members: Record<string, number>;
}

export interface BaSchema {
  version: number;
  gameVersion: string;
  schemaSnapshot?: string;
  databaseSha256?: string;
  types: Record<string, BaSchemaType>;
  enums: Record<string, BaSchemaEnum>;
  [key: string]: unknown;
}

export interface BaEndpointConfig {
  version: 1;
  region: BaRegion;
  label: string;
  serverInfoUrl: string;
  resourceBaseUrl?: string;
  tableCatalogPath: string;
  mediaCatalogPath: string;
  bundleCatalogPath: string;
  excelDbKey: string;
}

export interface BaConfigSnapshot {
  version: 1;
  schemas: Partial<
    Record<
      BaRegion,
      {
        schema: BaSchema;
        source: 'custom';
        updatedAt: string;
        originLabel?: string;
      }
    >
  >;
  endpoints: Partial<
    Record<
      BaRegion,
      {
        config: BaEndpointConfig;
        source: 'custom';
        updatedAt: string;
        originLabel?: string;
      }
    >
  >;
}

export const BA_CONFIG_STORAGE_KEY = 'onlystory.ba-config.v1';

export const BA_ALLOWLISTED_HOSTS = Object.freeze([
  'prod-clientpatch.bluearchiveyostar.com',
  'yostar-serverinfo.bluearchiveyostar.com',
  'ba.dn.nexoncdn.co.kr',
  'yuuka.cdn.diyigemt.com',
  'nxm-eu-bagl.nexon.com',
  'nxm-us-bagl.nexon.com',
  'nxm-kr-bagl.nexon.com',
  'nxm-tw-bagl.nexon.com',
  'pub-api.bluearchive.jp',
  'raw.githubusercontent.com',
]);

const ALLOWLISTED_HOST_SET = new Set<string>(BA_ALLOWLISTED_HOSTS);

export const DEFAULT_BA_SCHEMAS: Record<BaRegion, BaSchema> = {
  jp: bundledJpSchema as unknown as BaSchema,
  gl: bundledGlSchema as unknown as BaSchema,
};

// Current live SQLCipher key first, followed by pinned snapshot keys for
// offline snapshot fallback and local folder imports.
export const BUNDLED_BA_DATABASE_KEYS: Record<BaRegion, readonly string[]> = {
  jp: [
    '0f82c50a1f0131272729b8b3f56da47f45452f5f98460e1f25c757ebe7e6b975',
    '05f508236ff3dc4e5dc7cb6fcea0ede0d90a89753dc5e5d36c30393e9b072f48',
  ],
  gl: [
    '05f508236ff3dc4e5dc7cb6fcea0ede0d90a89753dc5e5d36c30393e9b072f48',
    'ef0aaca06f34b4a4be3172a75a3ea565e815f9ece35b1fb12b7a166ba0807bc4',
  ],
};

export const DEFAULT_BA_ENDPOINTS: Record<BaRegion, BaEndpointConfig> = {
  jp: {
    version: 1,
    region: 'jp',
    label: 'Blue Archive JP (Yostar Official)',
    serverInfoUrl: jpInfo,
    resourceBaseUrl: jpSnapshot.resourceBaseUrl,
    tableCatalogPath: 'TableBundles/TableCatalog.json',
    mediaCatalogPath: 'MediaResources/Catalog/MediaCatalog.json',
    bundleCatalogPath: 'Android/bundleDownloadInfo.json',
    excelDbKey: BUNDLED_BA_DATABASE_KEYS.jp[0],
  },
  gl: {
    version: 1,
    region: 'gl',
    label: 'Blue Archive Global (Nexon Official)',
    serverInfoUrl: 'https://nxm-eu-bagl.nexon.com/patch/server_info.json',
    tableCatalogPath: 'TableBundles/TableCatalog.json',
    mediaCatalogPath: 'MediaResources/Catalog/MediaCatalog.json',
    bundleCatalogPath: 'Android/bundleDownloadInfo.json',
    excelDbKey: BUNDLED_BA_DATABASE_KEYS.gl[0],
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isAllowlistedBaUrl(urlString: string): boolean {
  try {
    if (/[\x00-\x1f\x7f\\]/.test(urlString)) return false;
    const rawPath = urlString
      .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, '')
      .split(/[?#]/, 1)[0];
    if (/(?:%2e|%2f|%5c|%00)/i.test(rawPath)) return false;
    if (rawPath.split('/').some((seg) => seg === '.' || seg === '..'))
      return false;
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWLISTED_HOST_SET.has(host)) return false;
    if (host === 'raw.githubusercontent.com') {
      const path = decodeURIComponent(parsed.pathname);
      if (!path.startsWith('/ba-archive/') && !path.startsWith('/Sekai-World/'))
        return false;
    }
    const decoded = decodeURIComponent(parsed.pathname);
    if (decoded.split('/').some((seg) => seg === '.' || seg === '..'))
      return false;
    return true;
  } catch {
    return false;
  }
}

export function validateBaSchemaJson(input: unknown): BaSchema {
  if (!isRecord(input)) throw new Error('BA schema must be a JSON object.');
  if (typeof input.version !== 'number' || !Number.isInteger(input.version))
    throw new Error('BA schema is missing an integer "version" field.');
  if (typeof input.gameVersion !== 'string' || !input.gameVersion.trim())
    throw new Error('BA schema is missing a non-empty "gameVersion" field.');
  if (!isRecord(input.types))
    throw new Error('BA schema is missing a "types" object.');
  if (input.enums !== undefined && !isRecord(input.enums))
    throw new Error('BA schema "enums" must be an object.');

  const requiredTypes = ['ScenarioScriptExcel', 'ScenarioCharacterNameExcel'];
  for (const name of requiredTypes) {
    const entry = input.types[name];
    if (
      !isRecord(entry) ||
      !Array.isArray(entry.fields) ||
      !entry.fields.length
    )
      throw new Error(`BA schema is missing required type "${name}".`);
    for (const item of entry.fields) {
      if (
        !isRecord(item) ||
        typeof item.name !== 'string' ||
        !isRecord(item.field) ||
        !Number.isInteger(item.field.index) ||
        typeof item.field.cs_type !== 'string' ||
        typeof item.field.is_vector !== 'boolean'
      ) {
        throw new Error(
          `BA schema type "${name}" has an invalid field descriptor.`,
        );
      }
    }
  }

  return {
    ...(input as BaSchema),
    enums: (input.enums as Record<string, BaSchemaEnum>) ?? {},
  };
}

export function validateBaEndpointConfig(input: unknown): BaEndpointConfig {
  if (!isRecord(input))
    throw new Error('BA endpoint config must be a JSON object.');
  if (input.version !== 1)
    throw new Error('BA endpoint config must specify "version": 1.');
  if (input.region !== 'jp' && input.region !== 'gl')
    throw new Error('BA endpoint config "region" must be "jp" or "gl".');
  if (
    typeof input.serverInfoUrl !== 'string' ||
    !isAllowlistedBaUrl(input.serverInfoUrl)
  )
    throw new Error(
      'BA endpoint config "serverInfoUrl" must be an allowlisted HTTPS URL.',
    );
  if (
    input.resourceBaseUrl !== undefined &&
    (typeof input.resourceBaseUrl !== 'string' ||
      !isAllowlistedBaUrl(input.resourceBaseUrl))
  ) {
    throw new Error(
      'BA endpoint config "resourceBaseUrl" must be an allowlisted HTTPS URL.',
    );
  }
  for (const key of [
    'tableCatalogPath',
    'mediaCatalogPath',
    'bundleCatalogPath',
  ] as const) {
    const value = input[key];
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.includes('..') ||
      value.includes('\\')
    )
      throw new Error(`BA endpoint config "${key}" must be a safe path.`);
  }
  const key =
    typeof input.excelDbKey === 'string' && input.excelDbKey.trim()
      ? input.excelDbKey.trim()
      : DEFAULT_BA_ENDPOINTS[input.region].excelDbKey;
  if (!/^[a-f0-9]{64}$/i.test(key))
    throw new Error(
      'BA endpoint config "excelDbKey" must be a 64-character hex string.',
    );

  return {
    version: 1,
    region: input.region,
    label:
      typeof input.label === 'string' && input.label.trim()
        ? input.label.trim()
        : `Custom BA ${input.region.toUpperCase()}`,
    serverInfoUrl: input.serverInfoUrl,
    ...(typeof input.resourceBaseUrl === 'string' && input.resourceBaseUrl
      ? { resourceBaseUrl: input.resourceBaseUrl }
      : {}),
    tableCatalogPath: String(input.tableCatalogPath),
    mediaCatalogPath: String(input.mediaCatalogPath),
    bundleCatalogPath: String(input.bundleCatalogPath),
    excelDbKey: key.toLowerCase(),
  };
}

const emptyConfig = (): BaConfigSnapshot => ({
  version: 1,
  schemas: {},
  endpoints: {},
});

function readStoredConfig(): BaConfigSnapshot {
  try {
    if (typeof localStorage === 'undefined') return emptyConfig();
    const raw = localStorage.getItem(BA_CONFIG_STORAGE_KEY);
    if (!raw) return emptyConfig();
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return emptyConfig();
    const result = emptyConfig();
    if (isRecord(parsed.schemas)) {
      for (const region of ['jp', 'gl'] as const) {
        const entry = parsed.schemas[region];
        if (isRecord(entry) && entry.schema) {
          try {
            result.schemas[region] = {
              schema: validateBaSchemaJson(entry.schema),
              source: 'custom',
              updatedAt:
                typeof entry.updatedAt === 'string'
                  ? entry.updatedAt
                  : new Date().toISOString(),
              originLabel:
                typeof entry.originLabel === 'string'
                  ? entry.originLabel
                  : undefined,
            };
          } catch {
            // Skip corrupted stored override
          }
        }
      }
    }
    if (isRecord(parsed.endpoints)) {
      for (const region of ['jp', 'gl'] as const) {
        const entry = parsed.endpoints[region];
        if (isRecord(entry) && entry.config) {
          try {
            result.endpoints[region] = {
              config: validateBaEndpointConfig(entry.config),
              source: 'custom',
              updatedAt:
                typeof entry.updatedAt === 'string'
                  ? entry.updatedAt
                  : new Date().toISOString(),
              originLabel:
                typeof entry.originLabel === 'string'
                  ? entry.originLabel
                  : undefined,
            };
          } catch {
            // Skip corrupted stored override
          }
        }
      }
    }
    return result;
  } catch {
    return emptyConfig();
  }
}

let configSnapshot: BaConfigSnapshot = readStoredConfig();
const configListeners = new Set<() => void>();

function saveConfig(next: BaConfigSnapshot) {
  configSnapshot = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BA_CONFIG_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Keep in-memory override if localStorage is unavailable or full
  }
  for (const listener of configListeners) listener();
}

export function subscribeBaConfig(listener: () => void): () => void {
  configListeners.add(listener);
  return () => configListeners.delete(listener);
}

export function getBaConfigSnapshot(): BaConfigSnapshot {
  return configSnapshot;
}

export function getActiveBaSchema(region: BaRegion = 'jp'): {
  schema: BaSchema;
  source: 'bundled' | 'custom';
  updatedAt?: string;
  originLabel?: string;
} {
  const override = configSnapshot.schemas[region];
  if (override) return override;
  return { schema: DEFAULT_BA_SCHEMAS[region], source: 'bundled' };
}

export function getActiveBaEndpoint(region: BaRegion = 'jp'): {
  config: BaEndpointConfig;
  source: 'bundled' | 'custom';
  updatedAt?: string;
  originLabel?: string;
} {
  const override = configSnapshot.endpoints[region];
  if (override) return override;
  return { config: DEFAULT_BA_ENDPOINTS[region], source: 'bundled' };
}

export function importCustomBaSchema(
  region: BaRegion,
  input: unknown,
  originLabel?: string,
): BaSchema {
  const schema = validateBaSchemaJson(input);
  saveConfig({
    ...configSnapshot,
    schemas: {
      ...configSnapshot.schemas,
      [region]: {
        schema,
        source: 'custom',
        updatedAt: new Date().toISOString(),
        originLabel,
      },
    },
  });
  return schema;
}

export function importCustomBaEndpoint(
  input: unknown,
  originLabel?: string,
): BaEndpointConfig {
  const config = validateBaEndpointConfig(input);
  saveConfig({
    ...configSnapshot,
    endpoints: {
      ...configSnapshot.endpoints,
      [config.region]: {
        config,
        source: 'custom',
        updatedAt: new Date().toISOString(),
        originLabel,
      },
    },
  });
  return config;
}

export async function importBaConfigFromUrl(
  url: string,
  kind: 'schema' | 'endpoint',
  region: BaRegion = 'jp',
  fetchImpl?: typeof fetch,
): Promise<BaSchema | BaEndpointConfig> {
  if (!isAllowlistedBaUrl(url))
    throw new Error('Config URL must be an allowlisted HTTPS host.');
  let text: string;
  if (
    !fetchImpl &&
    typeof window !== 'undefined' &&
    window.onlystoryDesktop?.fetchAllowlisted
  ) {
    const res = await window.onlystoryDesktop.fetchAllowlisted(url, {
      maxBytes: 16 * 1024 * 1024,
    });
    text = new TextDecoder().decode(res.bytes);
  } else {
    const fn = fetchImpl ?? globalThis.fetch;
    const response = await fn(url, { credentials: 'omit' });
    if (!response.ok)
      throw new Error(`Config fetch returned HTTP ${response.status}`);
    text = await response.text();
  }
  const parsed = JSON.parse(text);
  return kind === 'schema'
    ? importCustomBaSchema(region, parsed, url)
    : importCustomBaEndpoint(parsed, url);
}

export function resetBaConfig(region?: BaRegion) {
  if (!region) {
    saveConfig(emptyConfig());
    return;
  }
  const schemas = { ...configSnapshot.schemas };
  const endpoints = { ...configSnapshot.endpoints };
  delete schemas[region];
  delete endpoints[region];
  saveConfig({ version: 1, schemas, endpoints });
}

export function resetBaConfigForTests() {
  configSnapshot = emptyConfig();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(BA_CONFIG_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
  for (const listener of configListeners) listener();
}
