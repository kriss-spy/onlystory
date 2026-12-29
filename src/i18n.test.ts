import { readFileSync, readdirSync } from 'node:fs';
import { parseSync, Visitor, type ESTree } from 'vite';
import { describe, expect, it } from 'vitest';
import { translate } from './i18n';
import { emptyData, parseData, mergeData } from './model';
import messages from './ui-messages.json';
import extraMessages from './ui-messages-extra.json';
import playbackMessages from './ui-messages-playback.json';
import libraryMessages from './ui-messages-library.json';

const translations = {
  ...messages,
  ...playbackMessages,
  ...extraMessages,
  ...libraryMessages,
};

describe('application language', () => {
  it('includes every literal UI message in the translation dictionaries', () => {
    const missing = new Set<string>();
    function check(message: ESTree.Argument) {
      if (message.type === 'ConditionalExpression') {
        check(message.consequent);
        check(message.alternate);
      } else if (message.type === 'LogicalExpression') {
        check(message.left);
        check(message.right);
      } else if (
        message.type === 'Literal' &&
        typeof message.value === 'string' &&
        !Object.hasOwn(translations, message.value)
      ) {
        missing.add(message.value);
      }
    }
    const visitor = new Visitor({
      CallExpression({ callee, arguments: args }) {
        if (callee.type !== 'Identifier') return;
        if (callee.name === 't') check(args[0]);
        if (callee.name === 'translate') check(args[1]);
      },
    });
    const src = new URL('./', import.meta.url);
    for (const file of readdirSync(src, {
      recursive: true,
      encoding: 'utf8',
    })) {
      // The fixture helper t() creates story dialogue, not UI messages.
      if (file === 'fixtures.ts' || file.endsWith('.test.ts')) continue;
      if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
      const source = readFileSync(new URL(file, src), 'utf8');
      visitor.visit(parseSync(file, source).program);
    }
    expect([...missing]).toEqual([]);
  });

  it('preserves interpolation parameters in Chinese and Japanese messages', () => {
    expect(translate('zh-CN', 'App language')).toBe('应用语言');
    expect(translate('ja', 'App language')).toBe('アプリの言語');
    const placeholders = (text: string) =>
      (text.match(/\{\w+\}/g) ?? []).sort();
    for (const [source, entry] of Object.entries(translations)) {
      for (const locale of ['zh-CN', 'ja'] as const) {
        expect(entry[locale].trim(), `${locale}: ${source}`).toBeTruthy();
        expect(placeholders(entry[locale]), `${locale}: ${source}`).toEqual(
          placeholders(source),
        );
      }
    }
  });
  it('keeps authored content separate and interpolates unknown messages safely', () => {
    expect(translate('ja', 'Unknown {count}', { count: 3 })).toBe('Unknown 3');
    expect(translate('en', '{name} {missing}', { name: '$&' })).toBe(
      '$& {missing}',
    );
  });
  it('validates and restores the global UI language without changing story preferences', () => {
    const data = emptyData();
    data.preferences.uiLocale = 'ja';
    const restored = parseData(JSON.parse(JSON.stringify(data)));
    expect(restored.preferences.uiLocale).toBe('ja');
    expect(restored.preferences.textLocale).toBe(data.preferences.textLocale);
    expect(mergeData(emptyData(), restored).preferences.uiLocale).toBe('ja');
    expect(
      parseData({
        ...data,
        preferences: { ...data.preferences, uiLocale: 'invalid' },
      }).preferences.uiLocale,
    ).toBeUndefined();
  });
});
