import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Check,
  Circle,
  Download,
  Ellipsis,
  FolderOpen,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { transferFraction } from '../download-status';
import { isBaImport, isDynamicGfl1 } from '../downloads/providers';
import { useI18n } from '../i18n';
import { isRead, passageUrl, startSave, type Episode } from '../model';
import { isInstalled, useStore } from '../store';
import { useDownloadSelection } from './DownloadSelection';
import { IconButton } from './Primitives';

type Target = {
  episodes: Episode[];
  scope: 'event' | 'chapter' | 'story';
  title: string;
};
type Menu = Target & { x: number; y: number; trigger: HTMLElement };
const Context = createContext<(menu: Menu) => void>(() => {});

export function ActionMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<Menu>();
  const location = useLocation();
  useEffect(() => setMenu(undefined), [location.key]);
  return (
    <Context.Provider value={setMenu}>
      {children}
      {menu &&
        createPortal(
          <ActionMenu menu={menu} close={() => setMenu(undefined)} />,
          document.body,
        )}
    </Context.Provider>
  );
}

export function useStoryMenu() {
  const open = useContext(Context);
  const { selecting } = useDownloadSelection();
  return (target: Target) => (event: MouseEvent<HTMLElement>) => {
    if (selecting || event.shiftKey || window.getSelection()?.toString())
      return;
    event.preventDefault();
    const trigger =
      event.currentTarget.querySelector<HTMLElement>('.actions-trigger') ??
      event.currentTarget;
    const box = trigger.getBoundingClientRect();
    open({
      ...target,
      trigger,
      x: event.clientX || box.left,
      y: event.clientY || box.bottom,
    });
  };
}

function useActions({ episodes, scope }: Target) {
  const { t } = useI18n();
  const { data, transfers, cancel } = useStore();
  const { eligible, start } = useDownloadSelection();
  const available = episodes.filter(eligible);
  const active = episodes
    .map((e) => transfers[e.id])
    .filter((job) => job?.status === 'downloading');
  const imported = !window.onlystoryDesktop && available.some(isBaImport);
  const failed = available.some((e) => transfers[e.id]?.status === 'failed');
  const remaining = available.length < episodes.length;
  const label = imported
    ? t(available.length === 1 ? 'Import story' : 'Import folder')
    : failed
      ? t('Retry download')
      : remaining
        ? t('Download remaining')
        : t(
            scope === 'event'
              ? 'Download event'
              : scope === 'chapter'
                ? 'Download chapter'
                : 'Download story',
          );
  const Icon = imported ? FolderOpen : failed ? RotateCw : Download;
  const installed = episodes.every((e) => isInstalled(data, e));
  return {
    active,
    available,
    imported,
    failed,
    remaining,
    Icon,
    label,
    installed,
    run: () => start(available),
    stop: () => active.forEach((job) => cancel(job.episodeId)),
  };
}

export function StoryActions(target: Target) {
  const { t } = useI18n();
  const open = useContext(Context);
  const { selecting } = useDownloadSelection();
  const {
    active,
    available,
    imported,
    failed,
    remaining,
    Icon,
    label,
    installed,
    run,
    stop,
  } = useActions(target);
  if (selecting) return null;
  const job = active[0];
  const value =
    job && active.some((j) => j.filesTotal || j.fraction != null)
      ? Math.round(
          (active.reduce((sum, j) => sum + transferFraction(j), 0) * 100) /
            active.length,
        ) + '%'
      : t('Downloading');
  return (
    <div className="story-actions">
      {job ? (
        <button
          key="cancel"
          className="transfer-action"
          onClick={stop}
          title={t('Cancel download')}
          aria-label={t('Cancel download {story}', { story: target.title })}
        >
          {value}
          <X size={14} />
        </button>
      ) : available.length ? (
        <button
          key="download"
          className="direct-download"
          onClick={run}
          title={label}
          aria-label={`${label} · ${target.title}`}
        >
          <Icon size={16} />
          <span>
            {imported
              ? t('Import')
              : failed
                ? t('Retry')
                : remaining
                  ? t('Download remaining')
                  : t('Download')}
          </span>
        </button>
      ) : installed ? (
        <Check
          className="installed-check"
          size={18}
          aria-label={t('Downloaded')}
        />
      ) : (
        <small className="pending-source">{t('Downloader pending')}</small>
      )}
      <IconButton
        label={t('More actions for {title}', { title: target.title })}
        className="actions-trigger"
        aria-haspopup="menu"
        onClick={(event) => {
          const trigger = event.currentTarget;
          const box = trigger.getBoundingClientRect();
          open({ ...target, trigger, x: box.right, y: box.bottom + 4 });
        }}
      >
        <Ellipsis size={18} />
      </IconButton>
    </div>
  );
}

function ActionMenu({ menu, close }: { menu: Menu; close: () => void }) {
  const { t } = useI18n();
  const { data, download, remove, markRead } = useStore();
  const { active, available, Icon, label, run, stop } = useActions(menu);
  const location = useLocation();
  const ref = useRef<HTMLDivElement>(null);
  const { episodes, trigger } = menu;
  const installed = episodes.filter((e) => data.installed[e.id]);
  const read = episodes.every((e) => isRead(data, e));
  const first = episodes.find((e) => !isRead(data, e)) ?? episodes[0];
  useLayoutEffect(() => {
    const node = ref.current!;
    node.style.left =
      Math.max(6, Math.min(menu.x, innerWidth - node.offsetWidth - 6)) + 'px';
    node.style.top =
      Math.max(6, Math.min(menu.y, innerHeight - node.offsetHeight - 6)) + 'px';
    node
      .querySelector<HTMLElement>('[role=menuitem]')
      ?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (!node.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', outside, true);
    };
  }, [menu]);
  function dismiss() {
    close();
    trigger.focus({ preventScroll: true });
  }
  const here = location.pathname + location.search;
  const inEvent = location.pathname.includes('/events/');
  return (
    <div
      className="story-menu"
      ref={ref}
      role="menu"
      aria-label={menu.title}
      onClick={dismiss}
      onKeyDown={(event) => {
        const items = [
          ...ref.current!.querySelectorAll<HTMLElement>('[role=menuitem]'),
        ];
        const i = items.indexOf(document.activeElement as HTMLElement);
        if (event.key === 'Escape' || event.key === 'Tab') {
          dismiss();
          return;
        }
        const index = (
          {
            ArrowDown: (i + 1) % items.length,
            ArrowUp: (i + items.length - 1) % items.length,
            Home: 0,
            End: items.length - 1,
          } as Record<string, number>
        )[event.key];
        if (index !== undefined) {
          event.preventDefault();
          items[index].focus();
        }
      }}
    >
      <Link
        role="menuitem"
        to={passageUrl(first, data.saves[first.id] ?? startSave(first))}
        state={{
          from: inEvent ? here : undefined,
          catalogFrom: inEvent ? location.state?.from : here,
        }}
      >
        <BookOpen size={16} />
        {t('Open in reader')}
      </Link>
      {available.length > 0 && (
        <button role="menuitem" onClick={run}>
          <Icon size={16} />
          {label}
        </button>
      )}
      {menu.scope === 'story' &&
        !active.length &&
        installed.length === 1 &&
        ((isDynamicGfl1(first) && !window.onlystoryDesktop) ||
          (first.dynamicSource?.kind === 'ba-live' &&
            window.onlystoryDesktop?.prepareCatalogAsset)) && (
          <button role="menuitem" onClick={() => download(first)}>
            <RotateCw size={16} />
            {t('Download again')}
          </button>
        )}
      {active.length > 0 && (
        <button role="menuitem" onClick={stop}>
          <X size={16} />
          {t('Cancel download')}
        </button>
      )}
      <button role="menuitem" onClick={() => markRead(episodes, !read)}>
        {read ? <Circle size={16} /> : <Check size={16} />}
        {t(read ? 'Mark unread' : 'Mark read')}
      </button>
      {installed.length > 0 && !active.length && (
        <button
          role="menuitem"
          className="remove-media"
          onClick={() => remove(installed)}
        >
          <Trash2 size={16} />
          {t('Remove downloaded media')}
        </button>
      )}
    </div>
  );
}
