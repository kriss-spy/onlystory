import { describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import type { Episode } from '../../model';
import type { BaProgram } from './types';
import { openRussianPack } from './russian';
import { russianSourceHash } from './russian-source';
import { sha256 } from '../../downloads/ba/output-cache.mjs';
import spec from '../../../desktop/ba-russian.json';
import sources from './russian-sources.json';

vi.mock('../../../desktop/ba-russian.json', () => ({
  default: { original: {}, version: '1.0.0' },
}));
vi.mock('./russian-sources.json', () => ({
  default: { hashes: {}, aliases: {} },
}));

const chapter = {
  id: 'ba-jp-31140',
  game: 'ba',
  textLocales: ['ja', 'en'],
  nodes: [
    {
      id: '31140:53',
      kind: 'text',
      source: { row: 53 },
      speaker: '話者',
      text: { ja: '違う！', en: 'No!', 'zh-CN': '不对！' },
      scene: {},
      next: '31140:54',
    },
    {
      id: '31140:54',
      kind: 'choice',
      source: { row: 54 },
      speaker: '',
      text: { ja: '' },
      scene: {},
      choices: [
        { id: 's1', label: { ja: 'はい', en: 'Yes' }, next: '31140:end' },
      ],
    },
  ],
} as Episode;

async function fixture() {
  const zip = new Uint8Array(
    zipSync({
      'onlystory-ru-translation/manifest.json': strToU8(
        JSON.stringify({ version: '1.0.1' }),
      ),
      'onlystory-ru-translation/ru/index.json': strToU8(
        JSON.stringify({
          groups: [31140],
          titles: { 'ba-jp-31140': 'Заголовок' },
          names: { 話者: 'Имя' },
          collections: { test: 'Глава' },
        }),
      ),
      'onlystory-ru-translation/ru/31140.json': strToU8(
        JSON.stringify({
          group: 31140,
          rows: { 53: 'Ошибка!', 54: '[ns1] Да', 55: 'Зал[wa:300]' },
        }),
      ),
    }),
  );
  Object.assign(spec.original, {
    bytes: zip.byteLength,
    sha256: await sha256(zip),
  });
  sources.hashes[31140] = [await russianSourceHash(chapter.nodes)];
  return zip;
}
describe('Blue Archive Russian fan translation', () => {
  it('never overwrites a later project correction with the legacy fix', async () => {
    const zip = await fixture();
    const later = { ...spec.original, version: '1.0.1' };
    Object.assign(spec.original, { sha256: 'different' });
    const pack = await openRussianPack(zip, later);
    expect(pack.version).toBe('1.0.1');
    const copy = structuredClone(chapter);
    expect(await pack.apply(copy)).toBe(true);
    expect(copy.nodes[0].text.ru).toBe('Ошибка!');
  });
  it('checks the exact ZIP before opening any files', async () => {
    const zip = await fixture();
    zip[0] ^= 1;
    await expect(openRussianPack(zip)).rejects.toThrow('Unexpected');
  });
  it('limits catalog entries to JP and keeps the original graph and other languages', async () => {
    const pack = await openRussianPack(await fixture());
    for (const other of [
      { ...chapter, game: 'gfl1' as const },
      { ...chapter, id: 'ba-gl-31140' },
    ]) {
      expect(pack.catalog(other)).toBe(other);
      expect(await pack.apply(other)).toBe(false);
    }
    const copy = pack.catalog(chapter, 'test');
    expect(copy.titleLocales?.ru).toBe('Заголовок');
    expect(copy.collectionLocales?.ru).toBe('Глава');
    expect(copy.textLocales).toContain('ru');
    const program = { rowLocales: { en: ['existing'] } } as BaProgram;
    expect(await pack.apply(copy, program)).toBe(true);
    expect(await russianSourceHash(copy.nodes)).toEqual(
      await russianSourceHash(chapter.nodes),
    );
    expect(copy.nodes[0].text).toMatchObject(chapter.nodes[0].text);
    expect(copy.nodes[0].text.ru).toContain('Тебе показалось');
    expect(copy.nodes[0].speakerLocales?.ru).toBe('Имя');
    expect(copy.nodes[1].choices?.[0].label.ru).toBe('Да');
    expect(program.rowLocales?.ru?.[55]).toBe('Зал[wa:300]');
    expect(program.rowLocales?.en).toEqual(['existing']);
    expect(chapter.nodes[0].text.ru).toBeUndefined();
  });
  it('withholds an entire changed chapter even when indices and choice counts match', async () => {
    const pack = await openRussianPack(await fixture());
    const copy = structuredClone(chapter);
    copy.nodes[1].choices![0].next = '31140:53';
    expect(await pack.apply(copy)).toBe(false);
    expect(copy.nodes[0].text.ru).toBeUndefined();
  });
});
