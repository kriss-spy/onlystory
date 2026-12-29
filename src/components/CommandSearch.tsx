import { useState } from 'react';
import {
  Check,
  ChevronRight,
  Command,
  Languages,
  Palette,
  Settings2,
  type LucideIcon,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { Locale } from '../model';
import { useStore } from '../store';
import {
  appearances,
  languageNames,
  localeNames,
  locales,
  uiLocales,
  settingsSections,
  type SettingsSection,
  useSettingsOptions,
} from './settings-options';

interface PaletteCommand {
  label: string;
  icon: LucideIcon;
  run: () => void;
  shortcut?: string;
  keywords?: string[];
  selected?: boolean;
}

const sectionKeywords: Record<SettingsSection, string[]> = {
  Reading: [
    'Layout',
    'Dialogue size',
    'Characters per second',
    'Auto reading delay',
  ],
  Appearance: ['Game theme', 'Dialogue opacity'],
  Audio: ['Music volume', 'Sound effects volume', 'Voice volume'],
  Language: ['Player name'],
  Library: [
    'Startup game',
    'Source',
    'Export backup',
    'Restore backup',
    'App installation',
  ],
};

// Prefer literal matches, then shorter fuzzy matches (e.g. hstry → History).
function matchRank(term: string, query: string) {
  const normalized = term.toLowerCase().replace(/\s/g, '');
  if (normalized === query) return 0;
  if (normalized.includes(query)) return 1;
  let i = 0;
  for (const ch of normalized) if (ch === query[i]) i++;
  return i === query.length ? normalized.length : Infinity;
}

export function CommandSearch({
  commands,
  close,
  openSection,
}: {
  commands: PaletteCommand[];
  close: () => void;
  openSection: (section: SettingsSection) => void;
}) {
  const { t, locale } = useI18n();
  const { preferences } = useStore();
  const { p, scope, scoped, textLocales, catalogLocales } =
    useSettingsOptions();
  const [query, setQuery] = useState('');

  function language<L extends Locale | 'original'>(
    setting: string,
    values: L[],
    current: L | undefined,
    change: (value: L) => void,
  ) {
    const names = { ...languageNames, original: 'Original titles' };
    const labels = { ...localeNames, original: t('Original titles') };
    return values.map((value) => {
      const name = names[value];
      const display = labels[value];
      return {
        label: `${t(setting)} · ${display}`,
        keywords: [
          setting,
          name,
          `${setting} ${name}`,
          `${t(setting)} ${t(name)}`,
        ],
        icon: Languages,
        selected: value === current,
        run: () => change(value),
      };
    });
  }

  const settings: PaletteCommand[] = [
    ...appearances.map(([value, label]) => ({
      label: t('Set appearance to {theme}', { theme: t(label) }),
      keywords: [
        'Appearance',
        'Color mode',
        'Theme',
        label,
        `${label} theme`,
        `${label} mode`,
        `color mode ${label}`,
      ],
      icon: Palette,
      selected: value === p.theme,
      run: () => preferences({ theme: value }),
    })),
    ...language('App language', uiLocales, locale, (uiLocale) =>
      preferences({ uiLocale }),
    ),
    ...language('Text language', textLocales, p.textLocale, (textLocale) =>
      scoped({ textLocale }),
    ),
    ...language(
      'Catalog language',
      ['original', ...locales.filter((value) => catalogLocales.has(value))],
      p.catalogLocale ?? 'original',
      (catalogLocale) => scoped({ catalogLocale }),
    ),
    ...(scope === 'defaults' || scope === 'gfl2'
      ? language('Voice language', ['zh-CN', 'ja'], p.voice, (voice) =>
          scoped({ voice }),
        )
      : []),
    ...settingsSections.map((name) => ({
      label: `${t('Settings')} · ${t(name)}`,
      keywords: sectionKeywords[name],
      icon: Settings2,
      run: () => openSection(name),
    })),
  ];

  const q = query.toLowerCase().replace(/\s/g, '');
  const all: PaletteCommand[] = [
    ...commands.map((command) => ({
      ...command,
      label: t(command.label),
      keywords: [command.label],
    })),
    ...settings,
  ];
  const filtered = !q
    ? all
    : all
        .map((command) => {
          const terms = [
            command.label,
            ...(command.keywords ?? []).flatMap((word) => [word, t(word)]),
          ];
          return {
            command,
            rank: Math.min(...terms.map((term) => matchRank(term, q))),
          };
        })
        .filter(({ rank }) => Number.isFinite(rank))
        .sort((a, b) => a.rank - b.rank)
        .map(({ command }) => command);
  return (
    <div
      className="command-search"
      onKeyDown={(event) => {
        if (
          event.nativeEvent.isComposing ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        const target = event.target;
        if (event.key === 'Enter' && target instanceof HTMLInputElement) {
          if (!event.repeat)
            event.currentTarget.querySelector('button')?.click();
          return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>('input, button'),
        );
        const index = controls.indexOf(target as HTMLElement);
        controls[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
      }}
    >
      <label className="search-field">
        <Command size={17} />
        <input
          autoFocus
          aria-label={t('Find a command')}
          placeholder={t('Find a command…')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="command-list">
        {filtered.map((c) => (
          <button
            key={c.label}
            aria-pressed={c.selected}
            onClick={() => {
              close();
              setTimeout(c.run, 0);
            }}
          >
            <span>
              <c.icon size={17} />
              {c.label}
            </span>
            {c.selected ? (
              <Check size={16} aria-hidden />
            ) : c.shortcut ? (
              <kbd>{c.shortcut}</kbd>
            ) : (
              <ChevronRight size={14} />
            )}
          </button>
        ))}
        {!filtered.length ? (
          <p className="field-note">{t('No matching commands.')}</p>
        ) : null}
      </div>
    </div>
  );
}
