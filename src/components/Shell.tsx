import { ActionMenuProvider } from './StoryActions';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  BookOpen,
  PanelsTopLeft,
  ChevronDown,
  Bookmark,
  Check,
  ChevronRight,
  Command,
  Download,
  FlaskConical,
  History,
  Library,
  PanelLeft,
  Play,
  RefreshCw,
  Settings2,
  SkipForward,
  EyeOff,
  WifiOff,
  X,
  ArrowLeft,
  Maximize,
  Save,
} from 'lucide-react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useStore } from '../store';
import { readerCommand, UiContext } from '../ui';
import type { GlobalPanel, ReaderCommand } from '../ui';
import { IconButton, Panel } from './Primitives';
import { Settings } from './Settings';
import {
  DownloadSelectionProvider,
  DownloadNav,
  useDownloadSelection,
} from './DownloadSelection';
import { activeGame, rememberGame } from '../active-game';
import { games, gameById } from '../content';
import { gamePreferences } from '../model';
import { useI18n } from '../i18n';

export function Shell({ children }: { children: ReactNode }) {
  return (
    <DownloadSelectionProvider>
      <ActionMenuProvider>
        <ShellContent>{children}</ShellContent>
      </ActionMenuProvider>
    </DownloadSelectionProvider>
  );
}

function ShellContent({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const selection = useDownloadSelection();
  const location = useLocation();
  const navigate = useNavigate();
  const { notice, dismiss, data, catalogSync, checkForCatalogUpdates } =
    useStore();
  const [panel, setPanel] = useState<GlobalPanel | null>(null);
  const [query, setQuery] = useState('');
  const focus = useRef<HTMLElement | null>(null);
  const inReader = location.pathname.startsWith('/read/');
  const routeGame = gameById(
    location.pathname.match(/^\/(?:games|read)\/([^/]+)/)?.[1],
  )?.id;
  const game = routeGame ?? activeGame();
  const palette = data.preferences.gameThemes?.[game] ?? game;
  const theme = routeGame
    ? gamePreferences(data.preferences, game).theme
    : data.preferences.theme;
  useLayoutEffect(() => {
    // A previous route can finish rendering after a quick game switch.
    if (routeGame && location.pathname === window.location.pathname)
      rememberGame(routeGame);
  }, [routeGame, location.pathname]);
  useLayoutEffect(() => {
    document.documentElement.dataset.palette = palette;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme =
      theme === 'system' ? 'light dark' : theme;
    return () => {
      delete document.documentElement.dataset.palette;
    };
  }, [palette, theme]);
  const open = useCallback((name: GlobalPanel) => {
    focus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setQuery('');
    setPanel(name);
  }, []);
  const close = useCallback(() => setPanel(null), []);
  useEffect(() => {
    setPanel(null);
  }, [location.pathname]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      const dialog = document.querySelector('[role="dialog"]');
      if (
        inReader &&
        event.key === 'F11' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        if (!dialog && !event.repeat) readerCommand('fullscreen');
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (!dialog) {
          event.preventDefault();
          open('commands');
        }
        return;
      }
      const editing = (event.target as HTMLElement).closest(
        'input,select,textarea,[contenteditable="true"],video',
      );
      if (
        event.altKey ||
        dialog ||
        editing ||
        window.getSelection()?.toString()
      )
        return;
      if (event.ctrlKey || event.metaKey) {
        if (event.shiftKey || event.repeat) return;
        if (event.key === ',') {
          event.preventDefault();
          open('settings');
        } else if (inReader) {
          const command = (
            { c: 'chapters', h: 'history', s: 'checkpoint' } as const
          )[event.key.toLowerCase() as 'c' | 'h' | 's'];
          if (command) {
            event.preventDefault();
            readerCommand(command);
          }
        }
        return;
      }
      if (event.key === '?') {
        event.preventDefault();
        open('commands');
        return;
      }
      if (!inReader) return;
      if (!event.shiftKey && /^[1-9]$/.test(event.key)) {
        event.preventDefault();
        if (!event.repeat)
          readerCommand(`choice-${event.key}` as ReaderCommand);
        return;
      }
      const map: Record<string, ReaderCommand> = {
        ArrowLeft: 'previous',
        ArrowRight: 'next',
        a: 'auto',
        f: 'skip',
        b: 'bookmark',
        c: 'language-zh-CN',
        j: 'language-ja',
        e: 'language-en',
        u: 'hide',
      };
      const command =
        map[event.key.toLowerCase()] ??
        map[event.key] ??
        (event.code === 'Space' &&
        !(event.target as HTMLElement).closest('button,a')
          ? 'next'
          : undefined);
      if (command) {
        event.preventDefault();
        readerCommand(
          command === 'next' && event.repeat ? 'next-repeat' : command,
        );
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [inReader, open]);
  const commands = useMemo(
    () =>
      [
        {
          label: 'Library',
          icon: Library,
          run: () => navigate('/games'),
          shortcut: '',
        },
        {
          label: 'Bookmarks',
          icon: Bookmark,
          run: () => navigate('/bookmarks'),
          shortcut: '',
        },
        {
          label: 'Catalog',
          icon: PanelsTopLeft,
          run: () => navigate(`/games/${game}`),
          shortcut: '',
        },
        ...games.map((target) => ({
          label: `${target.name} (${target.shortName})`,
          icon: BookOpen,
          run: () => navigate(`/games/${target.id}`),
          shortcut: '',
        })),
        {
          label: 'Downloads',
          icon: Download,
          run: () => navigate('/downloads'),
          shortcut: '',
        },
        ...(/^\/games\/[^/]+(?:\/events\/[^/]+)?\/?$/.test(location.pathname)
          ? [
              {
                label: 'Select stories to download',
                icon: Download,
                run: selection.press,
                shortcut: '',
              },
            ]
          : []),
        {
          label: 'Check for story updates',
          icon: RefreshCw,
          run: () => void checkForCatalogUpdates(),
          shortcut: '',
        },
        {
          label: inReader ? 'Reader settings' : 'General settings',
          icon: Settings2,
          run: () => open('settings'),
          shortcut: 'Ctrl+,',
        },
        ...(inReader
          ? (
              [
                ['Chapters', PanelLeft, 'chapters', 'Ctrl+C'],
                ['History', History, 'history', 'Ctrl+H'],
                ['Save checkpoint', Save, 'checkpoint', 'Ctrl+S'],
                ['Save points', Save, 'saves', ''],
                ['Bookmark passage', Bookmark, 'bookmark', 'B'],
                ['Auto reading', Play, 'auto', 'A'],
                ['Fast-forward', SkipForward, 'skip', 'F'],
                ['Hide controls', EyeOff, 'hide', 'U'],
                ['Maximize reader', Maximize, 'fullscreen', 'F11'],
              ] as const
            ).map(([label, icon, command, shortcut]) => ({
              label,
              icon,
              run: () => readerCommand(command),
              shortcut,
            }))
          : []),
        {
          label: 'Cross-game design checks',
          icon: FlaskConical,
          run: () => navigate('/lab'),
          shortcut: '',
        },
      ].map((command) => ({ ...command, label: t(command.label) })),
    [
      checkForCatalogUpdates,
      inReader,
      navigate,
      open,
      selection.press,
      t,
      game,
      location.pathname,
    ],
  );
  const filtered = commands.filter((c) => {
    let i = 0;
    const q = query.toLowerCase().replaceAll(' ', '');
    for (const ch of c.label.toLowerCase()) if (ch === q[i]) i++;
    return i === q.length;
  });
  return (
    <UiContext.Provider value={{ open, active: panel }}>
      <div className={`app-shell ${inReader ? 'reading-shell' : ''}`}>
        {!inReader ? (
          <header className="app-header">
            <Link
              className="brand"
              to={`/games/${game}`}
              aria-label={`onlystory · ${t('Catalog')}`}
              title={`onlystory · ${t('Catalog')}`}
            >
              <BookOpen size={23} strokeWidth={2.2} />
              <span>onlystory</span>
            </Link>
            <label className="game-switch">
              <select
                aria-label={t('Switch game')}
                value={game}
                onChange={(event) => {
                  const next = gameById(event.target.value);
                  if (!next) return;
                  rememberGame(next.id);
                  navigate(`/games/${next.id}`);
                }}
              >
                {games.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <ChevronDown size={15} aria-hidden="true" />
            </label>
            <nav aria-label={t('Main navigation')}>
              <NavLink to={`/games/${game}`}>
                <PanelsTopLeft size={17} />
                {t('Catalog')}
              </NavLink>
              <NavLink to="/bookmarks">
                <Bookmark size={17} />
                {t('Bookmarks')}
              </NavLink>
              <DownloadNav />
            </nav>
            <div className="app-tools">
              {catalogSync.status !== 'idle' &&
              catalogSync.status !== 'up-to-date' ? (
                <CatalogSyncIndicator
                  status={catalogSync.status}
                  addedEpisodes={catalogSync.addedEpisodes}
                  onCheck={() => void checkForCatalogUpdates()}
                />
              ) : null}
              <IconButton
                label={t('Commands & shortcuts')}
                shortcut="Ctrl+K"
                onClick={() => open('commands')}
              >
                <Command size={18} />
              </IconButton>
              <IconButton
                label={t('Settings')}
                shortcut="Ctrl+,"
                onClick={() => open('settings')}
              >
                <Settings2 size={18} />
              </IconButton>
            </div>
          </header>
        ) : null}
        {children}
        {notice ? (
          <div className="toast" role="status">
            <span>{t(notice.message, notice.params)}</span>
            {notice.action ? (
              <button
                onClick={() => {
                  notice.action?.run();
                  dismiss();
                }}
              >
                {t(notice.action.label)}
              </button>
            ) : null}
            <IconButton label={t('Dismiss notification')} onClick={dismiss}>
              <X size={15} />
            </IconButton>
          </div>
        ) : null}
        <Panel
          open={panel === 'settings'}
          onClose={close}
          title={t('Settings')}
          description={t('Preferences are saved on this device.')}
          returnFocus={focus.current}
        >
          <Settings key={location.pathname} onNavigate={close} />
        </Panel>
        <Panel
          open={panel === 'commands'}
          onClose={close}
          title={t('Commands & shortcuts')}
          returnFocus={focus.current}
          variant="palette"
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
                onClick={() => {
                  close();
                  setTimeout(c.run, 0);
                }}
              >
                <span>
                  <c.icon size={17} />
                  {c.label}
                </span>
                {c.shortcut ? (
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
        </Panel>
      </div>
    </UiContext.Provider>
  );
}

function CatalogSyncIndicator({
  status,
  addedEpisodes,
  onCheck,
}: {
  status: 'syncing' | 'up-to-date' | 'updated' | 'offline' | 'error';
  addedEpisodes: number;
  onCheck: () => void;
}) {
  const { t } = useI18n();
  let label: string;
  let shortLabel = '';
  let icon: ReactNode;

  if (status === 'syncing') {
    label = t('Syncing story catalog…');
    shortLabel = t('Syncing…');
    icon = <RefreshCw size={15} className="sync-spin" aria-hidden="true" />;
  } else if (status === 'updated') {
    label =
      addedEpisodes === 1
        ? t('Catalog updated: 1 new story discovered. Click to check again.')
        : t(
            'Catalog updated: {count} new stories discovered. Click to check again.',
            { count: addedEpisodes },
          );
    shortLabel = `+${addedEpisodes}`;
    icon = <Check size={15} aria-hidden="true" />;
  } else if (status === 'offline') {
    label = t('Offline. Showing cached catalog. Click to retry.');
    shortLabel = t('Offline');
    icon = <WifiOff size={15} aria-hidden="true" />;
  } else if (status === 'error') {
    label = t('Catalog sync issue. Click to retry.');
    shortLabel = t('Sync error');
    icon = <AlertCircle size={15} aria-hidden="true" />;
  } else {
    label = t('Story catalog is up to date. Click to check again.');
    icon = <RefreshCw size={15} aria-hidden="true" />;
  }

  return (
    <button
      type="button"
      className="sync-status-button"
      data-sync-status={status}
      aria-label={label}
      title={label}
      aria-busy={status === 'syncing'}
      disabled={status === 'syncing'}
      onClick={onCheck}
    >
      {icon}
      {shortLabel ? (
        <span className="sync-status-label">{shortLabel}</span>
      ) : null}
    </button>
  );
}

export function PageTitle({
  eyebrow,
  title,
  children,
  back,
}: {
  eyebrow?: string;
  title: string;
  children?: ReactNode;
  back?: string;
}) {
  const { t } = useI18n();
  return (
    <header className="page-title">
      {back ? (
        <Link className="back-link" to={back}>
          <ArrowLeft size={16} />
          {t('Back')}
        </Link>
      ) : null}
      {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
      <h1>{title}</h1>
      {children}
    </header>
  );
}
