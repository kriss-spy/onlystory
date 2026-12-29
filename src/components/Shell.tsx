import { ActionMenuProvider } from './StoryActions';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  BookOpen,
  PanelsTopLeft,
  ChevronDown,
  Bookmark,
  Check,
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
import {
  catalogSyncSummary,
  type CatalogSyncSnapshot,
} from '../downloads/startup-sync';
import {
  desktopUpdateSnapshot,
  hasPromptedDesktopUpdate,
  markDesktopUpdatePrompted,
  runDesktopUpdateCheck,
  scheduleDesktopUpdateCheck,
  subscribeDesktopUpdate,
} from '../desktop-updates';
import { appSnapshot, subscribeApp } from '../pwa';
import { readerCommand, UiContext } from '../ui';
import type { GlobalPanel, ReaderCommand } from '../ui';
import { IconButton, Panel } from './Primitives';
import { Settings } from './Settings';
import { CommandSearch } from './CommandSearch';
import type { SettingsSection } from './settings-options';
import {
  DownloadSelectionProvider,
  DownloadNav,
  useDownloadSelection,
} from './DownloadSelection';
import { activeGame, rememberGame } from '../active-game';
import { games, gameById } from '../content';
import { useI18n } from '../i18n';

const switchOrder = { ba: 0, pjsk: 1, gfl1: 2, gfl2: 3 };
const switcherGames = [...games].sort(
  (a, b) => switchOrder[a.id] - switchOrder[b.id],
);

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
  const { data, catalogSync, checkForCatalogUpdates, notify } = useStore();
  const desktopUpdate = useSyncExternalStore(
    subscribeDesktopUpdate,
    desktopUpdateSnapshot,
  );
  const app = useSyncExternalStore(subscribeApp, appSnapshot);
  const [panel, setPanel] = useState<GlobalPanel | null>(null);
  const [section, setSection] = useState<SettingsSection>('Reading');
  const pwaPrompted = useRef(false);
  const focus = useRef<HTMLElement | null>(null);
  const inReader = location.pathname.startsWith('/read/');
  const updateChannel = data.preferences.updateChannel ?? 'stable';
  const autoCheckUpdates = data.preferences.autoCheckUpdates !== false;
  const availableDesktopRelease =
    typeof window !== 'undefined' &&
    window.onlystoryDesktop &&
    desktopUpdate.channel === updateChannel &&
    desktopUpdate.release?.available
      ? desktopUpdate.release
      : undefined;
  const pwaUpdateReady =
    typeof window !== 'undefined' &&
    !window.onlystoryDesktop &&
    app.updateReady;
  const routeGame = gameById(
    location.pathname.match(/^\/(?:games|read)\/([^/]+)/)?.[1],
  )?.id;
  const game = routeGame ?? activeGame();
  const palette = data.preferences.gameThemes?.[game] ?? game;
  const theme = data.preferences.theme;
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
    setSection('Reading');
    setPanel(name);
  }, []);
  const openSection = useCallback((name: SettingsSection) => {
    focus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setSection(name);
    setPanel('settings');
  }, []);
  const close = useCallback(() => setPanel(null), []);
  useEffect(() => {
    const allowInBrowserTest =
      typeof window !== 'undefined' &&
      Boolean(
        (window as Window & { __onlystoryAllowAutoUpdateCheck?: boolean })
          .__onlystoryAllowAutoUpdateCheck,
      );
    return scheduleDesktopUpdateCheck({
      channel: updateChannel,
      enabled: autoCheckUpdates,
      allowInBrowserTest,
    });
  }, [updateChannel, autoCheckUpdates]);
  useEffect(() => {
    if (inReader || panel === 'settings') return;
    if (
      availableDesktopRelease &&
      !hasPromptedDesktopUpdate(availableDesktopRelease.tag)
    ) {
      markDesktopUpdatePrompted(availableDesktopRelease.tag);
      notify(
        'Onlystory {version} is available.',
        { label: 'View update', run: () => openSection('Library') },
        { version: availableDesktopRelease.version },
      );
    } else if (pwaUpdateReady && !pwaPrompted.current) {
      pwaPrompted.current = true;
      notify('A new version of Onlystory is ready.', {
        label: 'View update',
        run: () => openSection('Library'),
      });
    }
  }, [
    availableDesktopRelease,
    pwaUpdateReady,
    inReader,
    panel,
    notify,
    openSection,
  ]);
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
        r: 'language-ru',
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
    () => [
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
      ...(typeof window !== 'undefined' && window.onlystoryDesktop
        ? [
            {
              label: 'Check for app updates',
              icon: ArrowUpCircle,
              run: () => {
                openSection('Library');
                void runDesktopUpdateCheck(updateChannel);
              },
              shortcut: '',
            },
          ]
        : []),
      {
        label: inReader ? 'Reader settings' : 'General settings',
        icon: Settings2,
        run: () => setPanel('settings'),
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
    ],
    [
      checkForCatalogUpdates,
      inReader,
      navigate,
      openSection,
      selection.press,
      updateChannel,
      game,
      location.pathname,
    ],
  );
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
                {switcherGames.map((g) => (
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
              {availableDesktopRelease ? (
                <button
                  type="button"
                  className="sync-status-button"
                  data-sync-status="updated"
                  aria-label={t(
                    desktopUpdate.status === 'ready'
                      ? 'Onlystory {version} is ready to install.'
                      : 'Onlystory {version} is available.',
                    { version: availableDesktopRelease.version },
                  )}
                  title={t(
                    desktopUpdate.status === 'ready'
                      ? 'Onlystory {version} is ready to install.'
                      : 'Onlystory {version} is available.',
                    { version: availableDesktopRelease.version },
                  )}
                  onClick={() => openSection('Library')}
                >
                  <ArrowUpCircle size={15} aria-hidden="true" />
                  <span className="sync-status-label">
                    {t(
                      desktopUpdate.status === 'ready'
                        ? 'Install {version}'
                        : 'Update {version}',
                      { version: availableDesktopRelease.version },
                    )}
                  </span>
                </button>
              ) : pwaUpdateReady ? (
                <button
                  type="button"
                  className="sync-status-button"
                  data-sync-status="updated"
                  aria-label={t('A new version of Onlystory is ready.')}
                  title={t('A new version of Onlystory is ready.')}
                  onClick={() => openSection('Library')}
                >
                  <ArrowUpCircle size={15} aria-hidden="true" />
                  <span className="sync-status-label">{t('Update ready')}</span>
                </button>
              ) : null}
              {catalogSync.status !== 'idle' &&
              catalogSync.status !== 'up-to-date' ? (
                <CatalogSyncIndicator
                  result={catalogSync}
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
        {panel !== 'settings' && <Notification />}
        <Panel
          open={panel === 'settings'}
          onClose={close}
          title={t('Settings')}
          description={t('Preferences are saved on this device.')}
          returnFocus={focus.current}
        >
          <Settings
            key={`${location.pathname}:${section}`}
            initialSection={section}
            onNavigate={close}
          />
          {/* Radix blocks interaction and focus outside the modal. */}
          <Notification />
        </Panel>
        <Panel
          open={panel === 'commands'}
          onClose={close}
          title={t('Commands & shortcuts')}
          returnFocus={focus.current}
          variant="palette"
        >
          <CommandSearch
            commands={commands}
            close={close}
            openSection={(name) => {
              setSection(name);
              setPanel('settings');
            }}
          />
        </Panel>
      </div>
    </UiContext.Provider>
  );
}

function Notification() {
  const { t } = useI18n();
  const { notice, dismiss } = useStore();
  if (!notice) return null;
  return (
    <div className="toast" role="status">
      <span>
        {typeof notice.message === 'string'
          ? t(notice.message, notice.params)
          : catalogSyncSummary(notice.message, t)}
      </span>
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
  );
}

function CatalogSyncIndicator({
  result,
  onCheck,
}: {
  result: CatalogSyncSnapshot;
  onCheck: () => void;
}) {
  const { t } = useI18n();
  const { status, addedEpisodes } = result;
  const syncing = status === 'syncing';
  const { icon: Icon, text } = {
    idle: { icon: RefreshCw, text: '' },
    syncing: { icon: RefreshCw, text: t('Syncing…') },
    'up-to-date': { icon: Check, text: '' },
    updated: { icon: Check, text: '' },
    offline: { icon: WifiOff, text: t('Offline') },
    error: { icon: AlertCircle, text: t('Sync error') },
    snapshot: { icon: AlertCircle, text: t('BA snapshot') },
  }[status];
  const summary = catalogSyncSummary(result, t);
  const label = syncing
    ? summary
    : `${summary} · ${t('Check for story updates')}`;
  const shortLabel = [addedEpisodes ? `+${addedEpisodes}` : '', text]
    .filter(Boolean)
    .join(' · ');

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
      <Icon
        size={15}
        className={syncing ? 'sync-spin' : undefined}
        aria-hidden="true"
      />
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
