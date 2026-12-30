export type GameId = 'gfl2' | 'pjsk' | 'ba' | 'gfl1';
export type UiLocale = 'en' | 'zh-CN' | 'ja';
export type Locale = UiLocale | 'ru';
export type TitleLocales = Partial<Record<Locale, string>>;
export type LocalizedText = Record<'en' | 'zh-CN', string> & {
  ja?: string;
  ru?: string;
};
export type VoiceLanguage = 'zh-CN' | 'ja';
export type Availability = 'available' | 'remote' | 'incomplete';
export type Fixture =
  | 'normal'
  | 'missing-background'
  | 'missing-voice'
  | 'loading'
  | 'offline'
  | 'expired'
  | 'unsupported';
export interface Actor {
  name: string;
  position: 'left' | 'right';
  expression: 'neutral' | 'surprised' | 'smile';
}
export interface Scene {
  fontScale?: number;
  autoAdvance?: boolean;
  textPauses?: { offset: number; delay: number }[];
  textPausesLocales?: Partial<
    Record<Locale, { offset: number; delay: number }[]>
  >;
  background: 'platform' | 'observatory' | 'corridor';
  actors: Actor[];
  effect?: 'rain' | 'signal';
  window?: 'narration' | 'dialogue' | 'system';
}
export interface MovieTrack {
  mime: string;
  init: { url: string; bytes: number };
  segments: { url: string; bytes: number; start: number; duration: number }[];
}
export interface MovieStreams {
  duration: number;
  video: MovieTrack;
  audio: Partial<Record<VoiceLanguage, MovieTrack>>;
}
export interface StoryNode {
  id: string;
  kind: 'text' | 'choice' | 'video' | 'unsupported' | 'end';
  speaker: string;
  text: LocalizedText;
  speakerLocales?: LocalizedText;
  playerName?: {
    token: string;
    fallback: string;
    fallbackLocales?: LocalizedText;
  };
  scene: Scene;
  next?: string;
  choices?: {
    id: string;
    label: LocalizedText;
    femaleLabel?: LocalizedText;
    next: string;
  }[];
  voice?: string;
  video?: string;
  movieStreams?: MovieStreams;
  performance?: { title: string; notice: string };
  femaleVideo?: {
    url: string;
    voices?: StoryNode['videoVoices'];
    subtitles?: StoryNode['videoSubtitles'];
    streams?: MovieStreams;
  };
  videoVoices?: Partial<Record<VoiceLanguage, { url: string }>>;
  videoSubtitles?: {
    url: string;
    language: string;
    label: string;
    default?: boolean;
  }[];
  bgm?: string;
  female?: { speaker: string; text: LocalizedText };
  source?: { script: string; row: number; contentId: number; index: number };
}
export interface Game {
  id: GameId;
  name: string;
  shortName: string;
  description: string;
  accent: string;
  cover: Scene['background'];
}
export interface CompilerDiagnostic {
  code: string;
  row?: number;
  detail: string;
}
export interface DynamicSourceMeta {
  kind: 'pjsk-live' | 'ba-live' | 'ba-local' | 'gfl1-live';
  discoveredAt: string;
  version?: string;
  coverUrl?: string;
  diagnostics?: CompilerDiagnostic[];
}
export interface Episode {
  titleLocales?: TitleLocales;
  collectionLocales?: TitleLocales;
  acquisition?:
    | 'pjsk-mmj-01-01-v1'
    | 'pjsk-live-v1'
    | 'ba-live-v1'
    | 'gfl1-live-v1'
    | (string & {});
  userDiscovered?: boolean;
  dynamicSource?: DynamicSourceMeta;
  titleAliases?: string[];
  collectionAliases?: string[];
  id: string;
  game: GameId;
  story: string;
  title: string;
  description: string;
  category:
    | 'Main story'
    | 'Event'
    | 'Side story'
    | 'Group story'
    | 'Mini story'
    | 'Relationship story'
    | 'Unclassified';
  eventType?: 'story' | 'collaboration' | 'special';
  order: number;
  date: string;
  minutes: number;
  availability: Availability;
  capabilities: string[];
  nodes: StoryNode[];
  assets: string[];
  origin?: 'game';
  textLocales?: Locale[];
  russianPackVersion?: string;
  completionLabel?: string;
  renderer?: { id: string; payload: unknown };
  readingMode?: 'text';
  preview?: boolean;
  collectionId?: string;
  group?: string;
  collectionNotice?: string;
  chapter?: {
    id: string;
    title: string;
    order: number;
    titleLocales?: TitleLocales;
  };
  placement?: {
    kind: 'side';
    branch: string;
    title?: string;
    after?: string;
  };
  nextEpisodeId?: string;
  entryNodeId?: string;
  sourceUrl?: string;
  content?: {
    url: string;
    count: number;
    format: 'gfl2-text-v1' | 'pjsk-text-v1' | 'gfl1-story-v1' | 'ba-text-v1';
    sceneUrl?: string;
    continuation?: { group: number; offset: number };
  };
}
// Persistence reuses serialized snapshots by identity, including their history.
export interface Frame {
  readonly node: string;
  readonly answers: Readonly<Record<string, string>>;
}
export interface ReadingSave {
  readonly route?: 'main' | 'chronology';
  readonly episodeId: string;
  readonly frames: readonly Frame[];
  readonly seen: readonly string[];
  readonly updatedAt: string;
  readonly completed: boolean;
  readonly videoTime: number;
}
export interface Bookmark {
  id: string;
  episodeId: string;
  label: string;
  snapshot: ReadingSave;
  createdAt: string;
}
const gameOverrideKeys = [
  'textLocale',
  'catalogLocale',
  'voice',
  'playerName',
  'textVariant',
  'waitVoice',
  'voiceVolume',
  'dialogueOpacity',
] as const;
export type GameOverrides = Partial<
  Pick<Preferences, (typeof gameOverrideKeys)[number]>
>;

export interface Preferences {
  uiLocale?: UiLocale;
  catalogLocale?: 'original' | Locale;
  catalogLayout?: 'list' | 'table' | 'grid';
  gameThemes?: Partial<Record<GameId, 'default' | GameId>>;
  games?: Partial<Record<GameId, GameOverrides>>;
  theme: 'system' | 'light' | 'dark';
  dialogueOpacity?: number;
  layout: 'scene' | 'desk' | 'text';
  chaptersOpen: boolean;
  fontSize: number;
  textSpeed: number;
  autoDelay: number;
  waitVoice: boolean;
  reducedMotion: boolean;
  panelWidth: number;
  textLocale: Locale;
  voice: VoiceLanguage;
  musicVolume: number;
  soundVolume: number;
  voiceVolume: number;
  source: 'device' | 'server-preview';
  textVariant: 'male' | 'female';
  playerName: string;
  autoSyncOnStartup?: boolean;
  autoCheckUpdates?: boolean;
  startupGame?: GameId;
  updateChannel?: 'stable' | 'prerelease';
}
export interface AppData {
  version: 1;
  preferences: Preferences;
  saves: Record<string, ReadingSave>;
  readStatus: Record<string, { read: boolean; updatedAt: number }>;
  bookmarks: Bookmark[];
  checkpoints: Bookmark[];
  installed: Record<string, boolean>;
  installations?: Record<
    string,
    {
      files: string[];
      voices: VoiceLanguage[];
      variants?: string[];
      repairPending?: boolean;
      baIntegrity?: 'verified' | 'warning' | 'failed';
    }
  >;
}

export const defaultPreferences: Preferences = {
  catalogLocale: 'original',
  theme: 'system',
  layout: 'scene',
  chaptersOpen: false,
  fontSize: 22,
  textSpeed: 45,
  autoDelay: 1.8,
  waitVoice: true,
  reducedMotion: false,
  panelWidth: 244,
  textLocale: 'en',
  voice: 'zh-CN',
  musicVolume: 0.18,
  soundVolume: 0.8,
  voiceVolume: 0.8,
  source: 'device',
  textVariant: 'male',
  playerName: '指挥官',
  autoSyncOnStartup: true,
  autoCheckUpdates: true,
  updateChannel: 'stable',
};
export const emptyData = (): AppData => ({
  version: 1,
  preferences: { ...defaultPreferences },
  saves: {},
  readStatus: {},
  bookmarks: [],
  checkpoints: [],
  installed: {},
});
export const isRead = (data: AppData, episode: Episode) =>
  data.readStatus[episode.id]?.read ??
  data.saves[episode.id]?.completed ??
  false;

export function setReadStatus(
  data: AppData,
  episodes: Pick<Episode, 'id'>[],
  read: boolean,
  updatedAt: number,
): AppData {
  const readStatus = { ...data.readStatus };
  for (const { id } of episodes) readStatus[id] = { read, updatedAt };
  return { ...data, readStatus };
}

export function saveProgress(
  data: AppData,
  save: ReadingSave,
  now: number,
): AppData {
  const id = save.episodeId;
  // Reopening a saved end card must not undo a manual unread mark. Only
  // reaching the end again changes it, and re-reading keeps a read mark.
  const next =
    save.completed && !data.saves[id]?.completed
      ? setReadStatus(data, [{ id }], true, now)
      : data;
  return { ...next, saves: { ...data.saves, [id]: save } };
}

export const nodeOf = (episode: Episode, save: ReadingSave) =>
  episode.nodes.find((n) => n.id === save.frames.at(-1)?.node) ??
  episode.nodes[0];
export function gamePreferences(
  preferences: Preferences,
  game: GameId,
): Preferences {
  return {
    ...preferences,
    ...preferences.games?.[game],
    dialogueOpacity:
      preferences.games?.[game]?.dialogueOpacity ??
      preferences.dialogueOpacity ??
      (preferences.gameThemes?.[game] === 'ba' ? 0 : 1),
  };
}
export function passageText(node: StoryNode, preferences: Preferences) {
  const variant =
    preferences.textVariant === 'female' ? node.female : undefined;
  return {
    speaker: playerNameText(
      variant?.speaker ??
        (node.speakerLocales
          ? localizedText(node.speakerLocales, preferences.textLocale)
          : node.speaker),
      preferences,
      node.playerName,
    ),
    text: playerNameText(
      localizedText(variant?.text ?? node.text, preferences.textLocale),
      preferences,
      node.playerName,
    ),
  };
}
export function playerNameText(
  text: string,
  preferences: Preferences,
  playerName?: StoryNode['playerName'],
) {
  const customName = preferences.playerName.trim();
  const hasCustomName =
    customName && customName !== defaultPreferences.playerName;
  // The pack appends a declined honorific to the name. Keep its case when
  // the honorific itself is the fallback (e.g. Сенсея, not Сенсей-сенсея).
  if (
    playerName?.token === '[USERNAME]' &&
    preferences.textLocale === 'ru' &&
    !hasCustomName
  )
    text = text.replaceAll('[USERNAME]-сенсе', 'Сенсе');
  const name = playerName
    ? hasCustomName
      ? customName
      : playerName.fallbackLocales
        ? localizedText(playerName.fallbackLocales, preferences.textLocale)
        : playerName.fallback
    : customName || '指挥官';
  return text.replaceAll(playerName?.token ?? '{}', () => name);
}
export const localizedText = (text: LocalizedText, locale: Locale) =>
  text[locale] || text.ja || text.en || text['zh-CN'];
export function startSave(episode: Episode): ReadingSave {
  return createSave(episode);
}

// Replay builds a private mutable history before publishing the snapshot.
function createSave(episode: Episode) {
  return {
    episodeId: episode.id,
    frames: [
      {
        node: episode.entryNodeId ?? episode.nodes[0]?.id ?? `${episode.id}:1`,
        answers: {},
      },
    ],
    seen: [] as string[],
    updatedAt: new Date().toISOString(),
    completed: false,
    videoTime: 0,
  };
}
export function markSeen(save: ReadingSave): ReadingSave {
  const node = save.frames.at(-1)!.node;
  return save.seen.includes(node)
    ? save
    : { ...save, seen: [...save.seen, node] };
}
// A single step resolves the same branch and validates the destination for
// interactive reading and replay, without copying the history during replay.
function step(
  node: StoryNode,
  frame: Frame,
  answer: string | undefined,
  lookup: (id: string) => StoryNode | undefined,
) {
  if (node.kind === 'unsupported' || node.kind === 'end') return;
  const choice =
    node.kind === 'choice'
      ? node.choices?.find((c) => c.id === answer)
      : undefined;
  const next = node.kind === 'choice' ? choice?.next : node.next;
  const target = next && lookup(next);
  if (!target) return;
  const answers = choice
    ? { ...frame.answers, [node.id]: choice.id }
    : { ...frame.answers };
  return { node: target, frame: { node: target.id, answers } };
}
export function advance(
  episode: Episode,
  save: ReadingSave,
  answer?: string,
): ReadingSave {
  const next = step(nodeOf(episode, save), save.frames.at(-1)!, answer, (id) =>
    episode.nodes.find((node) => node.id === id),
  );
  if (!next) return save;
  return {
    ...markSeen(save),
    frames: [...save.frames, next.frame],
    videoTime: 0,
    updatedAt: new Date().toISOString(),
    completed: next.node.kind === 'end',
  };
}
export function rewind(save: ReadingSave, index: number): ReadingSave {
  if (index < 0 || index >= save.frames.length) return save;
  return {
    ...save,
    frames: save.frames.slice(0, index + 1),
    completed: false,
    videoTime: 0,
    updatedAt: new Date().toISOString(),
  };
}
export function canFastForward(node: StoryNode): boolean {
  return node.kind === 'text';
}

// Only include the chosen branch. An unanswered choice or archive gap is the
// furthest position we can offer without inventing story state.
export function readingPath(
  episode: Episode,
  answers: Frame['answers'],
): Frame[] {
  const nodes = new Map(episode.nodes.map((node) => [node.id, node]));
  const visited = new Set<string>();
  const frames: Frame[] = [];
  let node = nodes.get(episode.entryNodeId ?? episode.nodes[0].id);
  let chosen: Frame['answers'] = {};
  while (node && !visited.has(node.id)) {
    visited.add(node.id);
    frames.push({ node: node.id, answers: chosen });
    if (node.kind === 'end' || node.kind === 'unsupported') break;
    if (node.kind === 'choice') {
      const selected = answers[node.id];
      const answer = node.choices?.find((choice) => choice.id === selected);
      if (!answer) break;
      chosen = { ...chosen, [node.id]: answer.id };
      node = nodes.get(answer.next);
    } else node = node.next ? nodes.get(node.next) : undefined;
  }
  return frames;
}

export function matchesRememberedFrame(
  frame: Frame,
  remembered: Frame | undefined,
) {
  return (
    frame === remembered ||
    (frame.node === remembered?.node &&
      JSON.stringify(frame.answers) === JSON.stringify(remembered.answers))
  );
}

// Preserve actual visits, including quiz retries. Only the chosen continuation
// is seekable; the remaining graph supplies a locked scale beyond the next gate.
export function readingTimeline(
  episode: Episode,
  save: ReadingSave,
  remembered: readonly Frame[] = [],
) {
  const nodes = new Map(episode.nodes.map((node) => [node.id, node]));
  const frames = [...save.frames];
  let followsRemembered = frames.every((frame, index) =>
    matchesRememberedFrame(frame, remembered[index]),
  );
  const visited = new Set<string>();
  let frame = frames.at(-1)!;
  while (!visited.has(frame.node)) {
    visited.add(frame.node);
    const node = nodes.get(frame.node);
    if (!node || node.kind === 'end' || node.kind === 'unsupported') break;
    const answer =
      node.kind === 'choice' && followsRemembered
        ? node.choices?.find(
            (choice) =>
              choice.id === remembered[frames.length]?.answers[node.id],
          )
        : undefined;
    const next = node.kind === 'choice' ? answer?.next : node.next;
    if (!next || !nodes.has(next) || visited.has(next)) break;
    frame = {
      node: next,
      answers: {
        ...frame.answers,
        ...(answer ? { [node.id]: answer.id } : {}),
      },
    };
    frames.push(frame);
    followsRemembered =
      followsRemembered &&
      matchesRememberedFrame(frame, remembered[frames.length - 1]);
  }
  const boundary = nodes.get(frames.at(-1)!.node);
  // Iterative postorder avoids recursion limits on long imported chapters.
  // Back edges are omitted from the estimate; actual repeated visits remain above.
  const depth = new Map<string, number>();
  const continuation = new Map<string, string>();
  const active = new Set<string>();
  const children = (id: string) => {
    const node = nodes.get(id);
    if (!node || node.kind === 'end' || node.kind === 'unsupported') return [];
    return node.kind === 'choice'
      ? (node.choices ?? []).map((choice) => choice.next)
      : node.next
        ? [node.next]
        : [];
  };
  if (boundary?.kind === 'choice') {
    const stack: { id: string; exit: boolean }[] = [
      { id: boundary.id, exit: false },
    ];
    while (stack.length) {
      const item = stack.pop()!;
      if (item.exit) {
        const next = children(item.id)
          .filter((id) => !active.has(id) && depth.has(id))
          .sort((a, b) => depth.get(b)! - depth.get(a)!)[0];
        if (next) continuation.set(item.id, next);
        depth.set(
          item.id,
          1 +
            Math.max(
              0,
              ...children(item.id)
                .filter((id) => !active.has(id))
                .map((id) => depth.get(id) ?? 0),
            ),
        );
        active.delete(item.id);
      } else if (!depth.has(item.id) && !active.has(item.id)) {
        active.add(item.id);
        stack.push({ id: item.id, exit: true });
        for (const id of children(item.id))
          if (!active.has(id) && nodes.has(id)) stack.push({ id, exit: false });
      }
    }
  }
  const choices = frames.flatMap((frame, index) =>
    nodes.get(frame.node)?.kind === 'choice' ? [index] : [],
  );
  // Preview the same longest continuation used by the locked progress scale.
  // These markers never make unanswered branches seekable.
  const previewed = new Set<string>(boundary ? [boundary.id] : []);
  let next = boundary ? continuation.get(boundary.id) : undefined;
  let position = frames.length;
  while (next && !previewed.has(next)) {
    previewed.add(next);
    if (nodes.get(next)?.kind === 'choice') choices.push(position);
    position++;
    next = continuation.get(next);
  }
  const reachableNodes = new Set(frames.map((frame) => frame.node));
  const total =
    frames.length + Math.max(0, (depth.get(boundary?.id ?? '') ?? 1) - 1);
  return {
    frames,
    upcoming: [...depth].flatMap(([node, remaining]) =>
      reachableNodes.has(node)
        ? []
        : [
            {
              node,
              position: total - remaining,
            },
          ],
    ),
    total,
    choices,
    locked: boundary?.kind === 'choice',
  };
}

export function passageUrl(
  episode: Episode,
  save: ReadingSave,
  extra = new URLSearchParams(),
): string {
  const params = new URLSearchParams(extra);
  const frame = save.frames.at(-1)!;
  // Discovery has no compiled entry yet. Row zero may be a scene command.
  if (
    episode.acquisition === 'ba-live-v1' &&
    !episode.nodes.length &&
    frame.node === episode.entryNodeId &&
    save.frames.length === 1
  )
    params.delete('line');
  else params.set('line', frame.node);
  if (
    new Set(save.frames.map((frame) => frame.node)).size !== save.frames.length
  ) {
    const visits: Record<string, string[]> = {};
    const choices = new Set(
      episode.nodes
        .filter((node) => node.kind === 'choice')
        .map((node) => node.id),
    );
    for (let i = 0; i < save.frames.length - 1; i++) {
      const node = save.frames[i].node;
      if (choices.has(node))
        (visits[node] ??= []).push(save.frames[i + 1].answers[node]);
    }
    params.set('choices', JSON.stringify(visits));
  } else if (Object.keys(frame.answers).length)
    params.set('choices', JSON.stringify(frame.answers));
  else params.delete('choices');
  return `/read/${episode.game}/${episode.id}${params.size ? '?' + params : ''}`;
}

// GFL1 variants retain their original source row. Canonical links may name that
// row, while links naming a particular compiled variant must remain exact.
function gfl1SourceId(episode: Episode, node: StoryNode): string | undefined {
  if (episode.game !== 'gfl1' || episode.renderer?.id !== 'gfl1') return;
  if (
    typeof node.source?.script === 'string' &&
    node.source.script &&
    Number.isInteger(node.source.row) &&
    node.source.row > 0
  )
    return `${node.source.script}:${node.source.row}`;
  if (node.kind === 'end') {
    const script = node.id.match(/^(.+):end(?::state-\d+)?$/)?.[1];
    if (script) return `${script}:end`;
  }
}
function matchesPassage(episode: Episode, node: StoryNode, requested: string) {
  return node.id === requested || gfl1SourceId(episode, node) === requested;
}

// Opening at the first passage needs no index. Build one per replay on the
// first other lookup, keeping the first match just like nodeOf and advance.
function replayLookup(episode: Episode) {
  let nodes: Map<string, StoryNode> | undefined;
  return (id: string) => {
    if (!nodes) {
      if (episode.nodes[0]?.id === id) return episode.nodes[0];
      nodes = new Map();
      for (const node of episode.nodes)
        if (!nodes.has(node.id)) nodes.set(node.id, node);
    }
    return nodes.get(id);
  };
}

// Some readers previously opened a standalone continuation without ever
// answering the opening chapter's choices. Keep that path independently usable.
function continuationEntry(episode: Episode) {
  const part = episode.content?.continuation;
  if (part)
    return episode.nodes.find((node) => (node.source?.row ?? -1) >= part.offset)
      ?.id;
}

export function restorePassage(
  episode: Episode,
  line: string,
  choices: string | null,
): ReadingSave {
  // Older discovery links used :0 for every BA chapter, even before compilation.
  if (
    episode.acquisition === 'ba-live-v1' &&
    !choices &&
    line === episode.id.split('-').at(-1) + ':0' &&
    !episode.nodes.some((n) => n.id === line)
  )
    return startSave(episode);
  let answers: Record<string, string | string[]> = {};
  if (choices) {
    const value: unknown = JSON.parse(choices);
    if (
      !record(value) ||
      !Object.values(value).every(
        (v) =>
          typeof v === 'string' ||
          (Array.isArray(v) &&
            v.length > 0 &&
            v.length <= 1000 &&
            v.every((a) => typeof a === 'string')),
      )
    )
      throw new Error('The branch information in this link is invalid.');
    answers = value as Record<string, string | string[]>;
  }
  let save = createSave(episode);
  const lookup = replayLookup(episode);
  const seen = new Set<string>();
  const consumed = new Map<string, number>();
  const visited = new Set<string>();
  let remaining = 0;
  for (const answer of Object.values(answers))
    if (Array.isArray(answer)) remaining += answer.length;
  let node = lookup(save.frames[0].node) ?? episode.nodes[0];
  for (let i = 0; node && i < 10000; i++) {
    if (!remaining && matchesPassage(episode, node, line)) {
      save.seen = [...seen];
      return save;
    }
    if (visited.has(node.id)) break;
    visited.add(node.id);
    const answerKey = Object.hasOwn(answers, node.id)
      ? node.id
      : (gfl1SourceId(episode, node) ?? node.id);
    const answer = answers[answerKey];
    const offset = consumed.get(answerKey) ?? 0;
    const selected = Array.isArray(answer) ? answer[offset] : answer;
    const frame = save.frames.at(-1)!;
    const next = step(node, frame, selected, lookup);
    if (!next) {
      const entry = continuationEntry(episode);
      const offset = episode.content?.continuation?.offset;
      const target = lookup(line);
      if (
        entry &&
        offset !== undefined &&
        answer === undefined &&
        node.kind === 'choice' &&
        (node.source?.row ?? Infinity) < offset &&
        (target?.kind === 'end' || (target?.source?.row ?? -1) >= offset)
      ) {
        save = createSave({ ...episode, entryNodeId: entry });
        node = lookup(entry)!;
        seen.clear();
        continue;
      }
      break;
    }
    if (Array.isArray(answer) && node.kind === 'choice') {
      consumed.set(answerKey, offset + 1);
      remaining--;
      // Revisiting a node can only change the path after consuming a retry.
      visited.clear();
    }
    seen.add(frame.node);
    save.frames.push(next.frame);
    node = next.node;
    save.completed = node.kind === 'end';
  }
  throw new Error('This passage is unavailable on the selected story branch.');
}

export function resumeSave(episode: Episode, save: ReadingSave): ReadingSave {
  if (episode.game === 'gfl1' && episode.renderer?.id === 'gfl1')
    return resumeGfl1Save(episode, save);
  const lookup = replayLookup(episode);
  if (save.frames.some((frame) => !lookup(frame.node)))
    throw new Error('This passage is unavailable in the current story.');
  const entry = continuationEntry(episode);
  const restored = startSave(
    entry && save.frames[0]?.node === entry
      ? { ...episode, entryNodeId: entry }
      : episode,
  );
  let frame = restored.frames[0];
  let valid = JSON.stringify(frame) === JSON.stringify(save.frames[0]);
  for (let i = 1; valid && i < save.frames.length; i++) {
    const original = save.frames[i];
    const next = step(
      lookup(frame.node)!,
      frame,
      original.answers[frame.node],
      lookup,
    );
    valid = !!next && JSON.stringify(next.frame) === JSON.stringify(original);
    if (next) frame = next.frame;
  }
  if (!valid)
    throw new Error(
      'This saved path no longer matches the available story. Your original save has been kept.',
    );
  return {
    ...save,
    seen: save.seen.filter((id) => lookup(id)),
    completed: lookup(frame.node)!.kind === 'end',
  };
}

function resumeGfl1Save(episode: Episode, save: ReadingSave): ReadingSave {
  if (!save.frames.length)
    throw new Error('This passage is unavailable in the current story.');
  const lookup = replayLookup(episode);
  const missing = new Set<string>();
  for (const frame of save.frames)
    if (!lookup(frame.node)) missing.add(frame.node);
  // Legacy saves may name source rows that now exist only as variants.
  if (missing.size) {
    for (const node of episode.nodes) {
      const source = gfl1SourceId(episode, node);
      if (source) missing.delete(source);
    }
    if (missing.size)
      throw new Error('This passage is unavailable in the current story.');
  }
  const { frames } = createSave(episode);
  const reached = new Map<string, string>();
  const origins = new Map<string, string>();
  const latestAnswers = new Map<string, string>();
  function validFrame(original: Frame, actual: Frame) {
    const node = lookup(actual.node);
    if (!node || !matchesPassage(episode, node, original.node)) return false;
    reached.set(original.node, actual.node);
    const projected: Record<string, string> = {};
    for (const [key, value] of Object.entries(actual.answers)) {
      const origin = origins.get(key) ?? key;
      if (!latestAnswers.has(origin) || latestAnswers.get(origin) === key)
        projected[origin] = value;
    }
    return (
      Object.keys(projected).length === Object.keys(original.answers).length &&
      Object.entries(projected).every(
        ([key, value]) => original.answers[key] === value,
      )
    );
  }
  let valid = validFrame(save.frames[0], frames[0]);
  for (let index = 1; valid && index < save.frames.length; index++) {
    const frame = frames.at(-1)!;
    const previous = lookup(frame.node)!;
    const original = save.frames[index];
    const canonical = gfl1SourceId(episode, previous);
    const answerKey = Object.hasOwn(original.answers, previous.id)
      ? previous.id
      : (canonical ?? previous.id);
    const next = step(previous, frame, original.answers[answerKey], lookup);
    if (previous.kind === 'choice' && next) {
      origins.set(previous.id, answerKey);
      latestAnswers.set(answerKey, previous.id);
    }
    valid = !!next && validFrame(original, next.frame);
    if (next) frames.push(next.frame);
  }
  if (!valid)
    throw new Error(
      'This saved path no longer matches the available story. Your original save has been kept.',
    );
  return {
    ...save,
    frames,
    seen: [
      ...new Set(
        save.seen.map((id) => reached.get(id) ?? id).filter((id) => lookup(id)),
      ),
    ],
    completed: lookup(frames.at(-1)!.node)!.kind === 'end',
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function parseSave(value: unknown): ReadingSave | null {
  if (
    !record(value) ||
    typeof value.episodeId !== 'string' ||
    !Array.isArray(value.frames) ||
    !value.frames.length ||
    value.frames.length > 10000 ||
    !Array.isArray(value.seen)
  )
    return null;
  if (
    !value.frames.every(
      (f) =>
        record(f) &&
        typeof f.node === 'string' &&
        record(f.answers) &&
        Object.values(f.answers).every((a) => typeof a === 'string'),
    ) ||
    !value.seen.every((x) => typeof x === 'string')
  )
    return null;
  return {
    episodeId: value.episodeId,
    ...(value.route === 'main' || value.route === 'chronology'
      ? { route: value.route }
      : {}),
    frames: value.frames as Frame[],
    seen: value.seen,
    completed: value.completed === true,
    updatedAt:
      typeof value.updatedAt === 'string'
        ? value.updatedAt
        : new Date().toISOString(),
    videoTime:
      typeof value.videoTime === 'number' && Number.isFinite(value.videoTime)
        ? Math.max(0, value.videoTime)
        : 0,
  };
}
export function parseData(input: unknown): AppData {
  if (!record(input) || input.version !== 1)
    throw new Error('This is not a supported Onlystory backup.');
  const data = emptyData();
  if (record(input.preferences)) {
    const p = input.preferences;
    for (const [key, allowed] of Object.entries({
      theme: ['system', 'light', 'dark'],
      layout: ['scene', 'desk', 'text'],
      textLocale: ['en', 'zh-CN', 'ja', 'ru'],
      uiLocale: ['en', 'zh-CN', 'ja'],
      catalogLocale: ['original', 'en', 'zh-CN', 'ja', 'ru'],
      voice: ['zh-CN', 'ja'],
      source: ['device', 'server-preview'],
      textVariant: ['male', 'female'],
      catalogLayout: ['list', 'table', 'grid'],
      startupGame: ['gfl2', 'pjsk', 'ba', 'gfl1'],
      updateChannel: ['stable', 'prerelease'],
    }))
      if (allowed.includes(p[key] as string))
        Object.assign(data.preferences, { [key]: p[key] });
    for (const [key, min, max] of [
      ['fontSize', 16, 32],
      ['textSpeed', 0, 100],
      ['autoDelay', 0.5, 10],
      ['panelWidth', 180, 360],
      ['musicVolume', 0, 1],
      ['soundVolume', 0, 1],
      ['voiceVolume', 0, 1],
      ['dialogueOpacity', 0, 1],
    ] as const)
      if (typeof p[key] === 'number' && Number.isFinite(p[key]))
        Object.assign(data.preferences, {
          [key]: Math.max(min, Math.min(max, p[key])),
        });
    for (const key of [
      'waitVoice',
      'reducedMotion',
      'chaptersOpen',
      'autoSyncOnStartup',
      'autoCheckUpdates',
    ] as const)
      if (typeof p[key] === 'boolean') data.preferences[key] = p[key];
    // Migrate the previous sample-voice mute without losing the user's choice.
    if (p.voice === 'off') data.preferences.voiceVolume = 0;
    if (typeof p.playerName === 'string')
      data.preferences.playerName = p.playerName.slice(0, 40);
    if (record(p.games)) {
      data.preferences.games = {};
      const legacyThemes = new Set<Preferences['theme']>();
      for (const game of ['gfl2', 'pjsk', 'ba', 'gfl1'] as const) {
        const raw = p.games[game];
        if (!record(raw)) continue;
        if (
          raw.theme === 'light' ||
          raw.theme === 'dark' ||
          raw.theme === 'system'
        )
          legacyThemes.add(raw.theme);
        const keys = gameOverrideKeys.filter((key) => Object.hasOwn(raw, key));
        const parsed = parseData({
          version: 1,
          preferences: Object.fromEntries(keys.map((key) => [key, raw[key]])),
        }).preferences;
        data.preferences.games[game] = Object.fromEntries(
          keys.map((key) => [key, parsed[key]]),
        );
      }
      // Older profiles saved appearance per game. Carry an unambiguous choice
      // forward when the app-wide setting was still at its default.
      if (data.preferences.theme === 'system' && legacyThemes.size === 1)
        data.preferences.theme = [...legacyThemes][0];
    }
    if (record(p.gameThemes)) {
      data.preferences.gameThemes = {};
      for (const game of ['gfl2', 'pjsk', 'ba', 'gfl1'] as const) {
        const theme = p.gameThemes[game];
        if (['default', 'gfl2', 'pjsk', 'ba', 'gfl1'].includes(theme as string))
          data.preferences.gameThemes[game] = theme as GameId | 'default';
      }
    }
  }
  if (record(input.saves))
    for (const [id, raw] of Object.entries(input.saves)) {
      const save = parseSave(raw);
      if (!save || save.episodeId !== id) continue;
      data.saves[id] = save;
      if (save.completed)
        data.readStatus[id] = {
          read: true,
          updatedAt: Date.parse(save.updatedAt) || 0,
        };
    }
  if (record(input.readStatus))
    for (const [id, marker] of Object.entries(input.readStatus)) {
      if (
        record(marker) &&
        typeof marker.read === 'boolean' &&
        typeof marker.updatedAt === 'number' &&
        Number.isFinite(marker.updatedAt)
      )
        data.readStatus[id] = {
          read: marker.read,
          updatedAt: marker.updatedAt,
        };
    }
  if (Array.isArray(input.bookmarks))
    for (const raw of input.bookmarks.slice(0, 10000)) {
      if (
        !record(raw) ||
        typeof raw.id !== 'string' ||
        typeof raw.label !== 'string' ||
        typeof raw.episodeId !== 'string'
      )
        continue;
      const snapshot = parseSave(raw.snapshot);
      if (snapshot && snapshot.episodeId === raw.episodeId)
        data.bookmarks.push({
          id: raw.id,
          label: raw.label.slice(0, 200),
          episodeId: raw.episodeId,
          snapshot,
          createdAt:
            typeof raw.createdAt === 'string'
              ? raw.createdAt
              : snapshot.updatedAt,
        });
    }
  if (Array.isArray(input.checkpoints))
    for (const raw of input.checkpoints.slice(0, 10000)) {
      if (
        !record(raw) ||
        typeof raw.id !== 'string' ||
        typeof raw.label !== 'string' ||
        typeof raw.episodeId !== 'string'
      )
        continue;
      const snapshot = parseSave(raw.snapshot);
      if (snapshot && snapshot.episodeId === raw.episodeId)
        data.checkpoints.push({
          id: raw.id,
          label: raw.label.slice(0, 200),
          episodeId: raw.episodeId,
          snapshot,
          createdAt:
            typeof raw.createdAt === 'string'
              ? raw.createdAt
              : snapshot.updatedAt,
        });
    }
  if (record(input.installed))
    for (const [id, value] of Object.entries(input.installed))
      if (typeof value === 'boolean') data.installed[id] = value;
  if (record(input.installations)) {
    data.installations = {};
    for (const [id, value] of Object.entries(input.installations))
      if (
        record(value) &&
        Array.isArray(value.files) &&
        value.files.every(
          (url) =>
            typeof url === 'string' &&
            url.startsWith('/') &&
            !url.startsWith('//'),
        ) &&
        Array.isArray(value.voices)
      )
        data.installations[id] = {
          files: value.files as string[],
          ...(value.baIntegrity === 'verified' ||
          value.baIntegrity === 'warning' ||
          value.baIntegrity === 'failed'
            ? { baIntegrity: value.baIntegrity }
            : {}),
          ...(value.repairPending === true ? { repairPending: true } : {}),
          voices: value.voices.filter(
            (voice): voice is VoiceLanguage =>
              voice === 'zh-CN' || voice === 'ja',
          ),
          ...(Array.isArray(value.variants)
            ? {
                variants: value.variants.filter(
                  (v): v is string =>
                    typeof v === 'string' &&
                    /^(male|female):(zh-CN|ja)$/.test(v),
                ),
              }
            : {}),
        };
  }
  return data;
}

export function mergeData(current: AppData, imported: AppData): AppData {
  const readStatus = { ...current.readStatus };
  for (const [id, marker] of Object.entries(imported.readStatus)) {
    if (!readStatus[id] || marker.updatedAt > readStatus[id].updatedAt)
      readStatus[id] = marker;
  }
  const saves = { ...current.saves };
  for (const [id, save] of Object.entries(imported.saves)) {
    if (
      !saves[id] ||
      Date.parse(save.updatedAt) > Date.parse(saves[id].updatedAt)
    )
      saves[id] = save;
  }
  const mergePoints = (a: Bookmark[], b: Bookmark[]) => [
    ...new Map([...a, ...b].map((point) => [point.id, point])).values(),
  ];
  return {
    ...current,
    preferences: {
      ...current.preferences,
      ...imported.preferences,
      games: { ...current.preferences.games, ...imported.preferences.games },
      gameThemes: {
        ...current.preferences.gameThemes,
        ...imported.preferences.gameThemes,
      },
    },
    saves,
    readStatus,
    bookmarks: mergePoints(current.bookmarks, imported.bookmarks),
    checkpoints: mergePoints(current.checkpoints, imported.checkpoints),
    installed: current.installed,
  };
}
