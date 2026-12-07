import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BA_ENDPOINTS,
  DEFAULT_BA_SCHEMAS,
  getActiveBaEndpoint,
  getActiveBaSchema,
  importBaConfigFromUrl,
  importCustomBaEndpoint,
  importCustomBaSchema,
  isAllowlistedBaUrl,
  resetBaConfig,
  resetBaConfigForTests,
  validateBaEndpointConfig,
  validateBaSchemaJson,
} from './ba-config';

function createStorageMock() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe('Refreshable BA Schema & Endpoint Config', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createStorageMock());
    resetBaConfigForTests();
  });

  afterEach(() => {
    resetBaConfigForTests();
    vi.unstubAllGlobals();
  });

  it('defaults to bundled JP/GL schemas and official endpoints', () => {
    const jpSchema = getActiveBaSchema('jp');
    expect(jpSchema.source).toBe('bundled');
    expect(jpSchema.schema.gameVersion).toBe(DEFAULT_BA_SCHEMAS.jp.gameVersion);

    const glEndpoint = getActiveBaEndpoint('gl');
    expect(glEndpoint.source).toBe('bundled');
    expect(glEndpoint.config.serverInfoUrl).toBe(
      DEFAULT_BA_ENDPOINTS.gl.serverInfoUrl,
    );
  });

  it('validates custom schema JSON and rejects malformed schemas', () => {
    const valid = structuredClone(DEFAULT_BA_SCHEMAS.jp);
    valid.gameVersion = '1.99.999999';
    const loaded = importCustomBaSchema('jp', valid, 'ba-jp-1.99.json');
    expect(loaded.gameVersion).toBe('1.99.999999');
    expect(getActiveBaSchema('jp').source).toBe('custom');
    expect(getActiveBaSchema('jp').schema.gameVersion).toBe('1.99.999999');

    expect(() => validateBaSchemaJson(null)).toThrow(/JSON object/);
    expect(() =>
      validateBaSchemaJson({ version: 1, gameVersion: '1.99', types: {} }),
    ).toThrow(/ScenarioScriptExcel/);
    expect(() =>
      validateBaSchemaJson({
        version: 'bad',
        gameVersion: '1.99',
        types: valid.types,
      }),
    ).toThrow(/integer "version"/);
  });

  it('validates custom endpoint config with strict allowlist enforcement and supports reset', () => {
    const custom = importCustomBaEndpoint(
      {
        version: 1,
        region: 'jp',
        label: 'Updated JP Mirror',
        serverInfoUrl:
          'https://yostar-serverinfo.bluearchiveyostar.com/r99_updated.json',
        resourceBaseUrl:
          'https://prod-clientpatch.bluearchiveyostar.com/r99_updated',
        tableCatalogPath: 'TableBundles/TableCatalog.json',
        mediaCatalogPath: 'MediaResources/Catalog/MediaCatalog.json',
        bundleCatalogPath: 'Android/bundleDownloadInfo.json',
        excelDbKey: 'a'.repeat(64),
      },
      'custom-endpoint.json',
    );
    expect(custom.label).toBe('Updated JP Mirror');
    expect(getActiveBaEndpoint('jp').source).toBe('custom');

    // Reject non-allowlisted host, HTTP, path traversal, bad key
    expect(() =>
      validateBaEndpointConfig({
        ...custom,
        serverInfoUrl: 'https://evil.example/server_info.json',
      }),
    ).toThrow(/allowlisted HTTPS URL/);
    expect(() =>
      validateBaEndpointConfig({
        ...custom,
        serverInfoUrl:
          'http://yostar-serverinfo.bluearchiveyostar.com/r99.json',
      }),
    ).toThrow(/allowlisted HTTPS URL/);
    expect(() =>
      validateBaEndpointConfig({
        ...custom,
        tableCatalogPath: '../secret.json',
      }),
    ).toThrow(/safe path/);
    expect(() =>
      validateBaEndpointConfig({
        ...custom,
        excelDbKey: 'not-a-hex-key',
      }),
    ).toThrow(/64-character hex/);

    // Allowlist helper checks
    expect(
      isAllowlistedBaUrl(
        'https://raw.githubusercontent.com/ba-archive/blue-archive/main/schema.json',
      ),
    ).toBe(true);
    expect(
      isAllowlistedBaUrl(
        'https://raw.githubusercontent.com/untrusted-user/repo/main/schema.json',
      ),
    ).toBe(false);

    // Reset restores bundled defaults
    resetBaConfig('jp');
    expect(getActiveBaEndpoint('jp').source).toBe('bundled');
    expect(getActiveBaSchema('jp').source).toBe('bundled');
  });

  it('fetches config from allowlisted HTTPS URL and blocks unallowlisted URLs', async () => {
    const valid = structuredClone(DEFAULT_BA_SCHEMAS.jp);
    valid.gameVersion = '1.88.000001';
    const mockFetch = vi.fn(
      async () => new Response(JSON.stringify(valid), { status: 200 }),
    );
    const loaded = await importBaConfigFromUrl(
      'https://raw.githubusercontent.com/ba-archive/blue-archive/main/schema.json',
      'schema',
      'jp',
      mockFetch as unknown as typeof fetch,
    );
    expect((loaded as { gameVersion: string }).gameVersion).toBe('1.88.000001');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    await expect(
      importBaConfigFromUrl(
        'https://attacker.example/schema.json',
        'schema',
        'jp',
        mockFetch as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/allowlisted HTTPS host/);
  });
});
