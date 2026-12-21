export interface WatchMediaTypeOption {
  value: string;
  label: string;
}

export const ARCHIVE_TITLE_SOURCE_OPTIONS: WatchMediaTypeOption[] = [
  { value: 'auto', label: '自动' },
  { value: 'title', label: '优先标题' },
  { value: 'hashtag', label: '优先标签' },
  { value: 'body', label: '优先正文' },
];

export interface WatchesViewModelOptions {
  message_filter_media_types?: Array<WatchMediaTypeOption | string>;
  schema_media_types?: string[];
}

export interface SettingsModelLike {
  options?: WatchesViewModelOptions;
}

export function watchMediaTypeOptions(options: WatchesViewModelOptions | undefined): WatchMediaTypeOption[] {
  const fromModel = options?.message_filter_media_types;
  if (Array.isArray(fromModel) && fromModel.length) {
    return fromModel.map((item) =>
      typeof item === 'string' ? { value: item, label: item } : { value: String(item.value), label: String(item.label || item.value) },
    );
  }
  const fromSchema = options?.schema_media_types;
  if (Array.isArray(fromSchema) && fromSchema.length) {
    return fromSchema.map((value) => ({ value: String(value), label: String(value) }));
  }
  return FALLBACK_MEDIA_TYPE_VALUES.map((value) => ({ value, label: value }));
}

export function mediaOptionValuesFromSettings(
  settingsModel: SettingsModelLike | undefined,
  schema: Record<string, unknown> | undefined,
): string[] {
  return watchMediaTypeOptionsFromSettings(settingsModel, schema).map((option) => option.value);
}

export function watchMediaTypeOptionsFromSettings(
  settingsModel: SettingsModelLike | undefined,
  schema: Record<string, unknown> | undefined,
): WatchMediaTypeOption[] {
  const schemaTypes = (schema?.message_filter as { media_types?: unknown } | undefined)?.media_types;
  return watchMediaTypeOptions({
    message_filter_media_types: settingsModel?.options?.message_filter_media_types,
    schema_media_types: Array.isArray(schemaTypes) ? schemaTypes.map(String) : undefined,
  });
}

export interface MediaTypesState {
  mode: 'inherit' | 'custom';
  selected: string[];
  knownOptions: string[];
  /** True when an existing override contains keys not present in the picker options. */
  hasUnknownKeys: boolean;
  /** Preserve explicit false values from an existing override without fabricating keys. */
  explicit?: Record<string, boolean>;
}

export function mediaTypesState(raw: unknown, optionValues: string[]): MediaTypesState {
  if (raw === null || raw === undefined || raw === '') {
    return { mode: 'inherit', selected: [], knownOptions: optionValues, hasUnknownKeys: false };
  }
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { mode: 'inherit', selected: [], knownOptions: optionValues, hasUnknownKeys: false };
    }
  }
  if (Array.isArray(parsed)) {
    const selected = parsed.map(String);
    const explicit = Object.fromEntries(
      Array.from(new Set([...optionValues, ...selected])).map((type) => [type, selected.includes(type)]),
    );
    return {
      mode: 'custom',
      selected,
      knownOptions: optionValues,
      hasUnknownKeys: selected.some((item) => !optionValues.includes(item)),
      explicit,
    };
  }
  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    if (record.use_global === true || record.inherit === true) {
      return { mode: 'inherit', selected: [], knownOptions: optionValues, hasUnknownKeys: false };
    }
    const selected = Object.keys(record).filter((key) => Boolean(record[key]));
    const explicit = Object.fromEntries(
      Object.entries(record).map(([key, value]) => [key, Boolean(value)]),
    );
    return {
      mode: 'custom',
      selected,
      knownOptions: optionValues,
      hasUnknownKeys: selected.some((item) => !optionValues.includes(item)),
      explicit,
    };
  }
  return { mode: 'inherit', selected: [], knownOptions: optionValues, hasUnknownKeys: false };
}

export function mediaTypesPayload(state: MediaTypesState): Record<string, boolean> | null {
  if (state.mode === 'inherit') return null;
  const union = Array.from(
    new Set([...state.knownOptions, ...state.selected, ...Object.keys(state.explicit || {})]),
  );
  return Object.fromEntries(
    union.map((type) => [
      type,
      state.selected.includes(type) ? true : Boolean(state.explicit?.[type]),
    ]),
  );
}

export function setMediaTypesMode(state: MediaTypesState, mode: 'inherit' | 'custom'): MediaTypesState {
  if (mode === 'custom' && !state.explicit && state.selected.length === 0) {
    const explicit = Object.fromEntries(state.knownOptions.map((type) => [type, true]));
    return { ...state, mode, selected: [...state.knownOptions], explicit };
  }
  return { ...state, mode };
}

export function toggleMediaType(state: MediaTypesState, type: string, enabled: boolean): MediaTypesState {
  const selected = enabled
    ? Array.from(new Set([...state.selected, type]))
    : state.selected.filter((item) => item !== type);
  return { ...state, selected, explicit: { ...(state.explicit || {}), [type]: enabled } };
}

export function hydrateWatchMediaTypes(
  preserved: MediaTypesState,
  optionValues: string[],
): MediaTypesState {
  if (preserved.mode !== 'custom') {
    return { ...preserved, knownOptions: optionValues, hasUnknownKeys: false };
  }
  const explicit: Record<string, boolean> = { ...(preserved.explicit || {}) };
  for (const option of optionValues) {
    if (!(option in explicit)) explicit[option] = preserved.selected.includes(option);
  }
  return {
    ...preserved,
    knownOptions: optionValues,
    explicit,
    hasUnknownKeys: preserved.selected.some((item) => !optionValues.includes(item)),
  };
}

export const FALLBACK_MEDIA_TYPE_VALUES = [
  'video',
  'photo',
  'audio',
  'document',
  'voice',
  'text',
  'animation',
  'video_note',
];

export interface WatchFormState {
  type: 'download' | 'forward';
  includeComment: boolean;
  commentDelay: string;
  resolveDeepLink: boolean;
  archiveByAuthor: boolean;
  archiveTitleSource: string;
  mediaTypesMode: 'inherit' | 'custom';
  mediaTypesSelected: string[];
}

/** Preserve fields not yet edited as-is when the backend cannot merge omitted keys. */
export function preservedWatchFields(watch: {
  archive_title_source?: string | null;
  media_types?: unknown;
}): { archiveTitleSource: string; mediaTypes: MediaTypesState } {
  const raw = watch.media_types;
  if (raw === null || raw === undefined) {
    return {
      archiveTitleSource: watch.archive_title_source || 'auto',
      mediaTypes: { mode: 'inherit', selected: [], knownOptions: [], hasUnknownKeys: false },
    };
  }
  const state = mediaTypesState(raw, []);
  return {
    archiveTitleSource: watch.archive_title_source || 'auto',
    mediaTypes: state,
  };
}

export interface WatchFormPayloadInput {
  formType: 'download' | 'forward';
  sourceLink: string;
  sourceLinks: string[];
  targetLink: string;
  includeComment: boolean;
  resolveDeepLink: boolean;
  archiveByAuthor: boolean;
  archiveTitleSource: string;
  commentDelay: string;
  mediaTypes: MediaTypesState;
}

export function watchDisplayCounts(watch: {
  type?: string;
  today_count?: number;
  event_count?: number;
  deferred_comment_count?: number;
  download_queue_count?: number;
  download_completed_count?: number;
}): { primary: string; detail: string } {
  if (watch.type === 'download') {
    return {
      primary: `队列 ${Number(watch.download_queue_count ?? 0)}`,
      detail: `已完成 ${Number(watch.download_completed_count ?? 0)}`,
    };
  }
  return {
    primary: `今日 ${Number(watch.today_count ?? 0)} / 共 ${Number(watch.event_count ?? 0)}`,
    detail: `延迟评论 ${Number(watch.deferred_comment_count ?? 0)}`,
  };
}

export function buildWatchPayload(input: WatchFormPayloadInput): Record<string, unknown> {
  const parsedDelay = input.commentDelay.trim() === '' ? null : Number(input.commentDelay);
  const isDownload = input.formType === 'download';
  const payload: Record<string, unknown> = {
    type: input.formType,
    source_link: input.sourceLink,
    source_links: input.sourceLinks,
    archive_by_author: input.archiveByAuthor,
    archive_title_source: input.archiveTitleSource,
    media_types: mediaTypesPayload(input.mediaTypes),
  };
  if (!isDownload) {
    payload.target_link = input.targetLink;
    payload.include_comment = input.includeComment;
    payload.resolve_deep_link = input.resolveDeepLink;
    payload.comment_delay_minutes =
      parsedDelay !== null && Number.isFinite(parsedDelay) ? parsedDelay : null;
  }
  return payload;
}

export function validateWatchForm(
  formType: 'download' | 'forward',
  sourceLink: string,
  targetLink: string,
  isEdit = false,
  sourceCount = 1,
): string | null {
  if (!sourceLink.trim()) return '请输入来源频道链接';
  if (isEdit && sourceCount > 1) return '编辑监听规则时只能保留一个来源频道';
  if (formType === 'forward' && !targetLink.trim()) return '请输入目标频道链接';
  return null;
}

export function normalizeCommentDelayFormValue(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

export function validateCommentDelay(input: string, includeComment: boolean): string | null {
  if (!includeComment || input.trim() === '') return null;
  const value = Number(input);
  if (!Number.isInteger(value) || value < 0 || value > 1440) {
    return '延迟分钟数必须是 0–1440 的整数，或留空继承全局设置';
  }
  return null;
}

export class PartialWatchCreateError extends Error {
  readonly created: number;
  readonly failedSource: string;
  readonly total: number;
  readonly remainingSources: string[];

  constructor(created: number, links: string[], failedSource: string, cause: string) {
    const total = links.length;
    super(`已创建 ${created}/${total} 条监听，来源 ${failedSource} 创建失败：${cause}`);
    this.name = 'PartialWatchCreateError';
    this.created = created;
    this.failedSource = failedSource;
    this.total = total;
    this.remainingSources = links.slice(created);
  }
}

export async function createWatchesOneByOne(
  payload: Record<string, unknown>,
  links: string[],
  post: (body: Record<string, unknown>) => Promise<unknown>,
): Promise<{ created: number }> {
  const { source_links: _ignored, ...rest } = payload;
  let created = 0;
  for (const link of links) {
    try {
      const body =
        rest.type === 'download'
          ? { ...rest, source_link: link, source_links: [link] }
          : { ...rest, source_link: link };
      await post(body);
      created += 1;
    } catch (error) {
      throw new PartialWatchCreateError(created, links, link, (error as Error).message || '未知错误');
    }
  }
  return { created };
}

export function allowedDeferredActions(status: string): Array<'run-now' | 'cancel' | 'retry'> {
  if (status === 'pending') return ['run-now', 'cancel'];
  if (status === 'running') return ['cancel'];
  if (status === 'failure' || status === 'cancelled') return ['retry'];
  return [];
}

export function sseStatusView(sseLive: boolean | undefined): {
  state: 'live' | 'offline' | 'unknown';
  text: string;
} {
  if (sseLive === true) return { state: 'live', text: '● SSE 实时' };
  if (sseLive === false) return { state: 'offline', text: '○ SSE 离线' };
  return { state: 'unknown', text: '○ SSE 状态未知' };
}
