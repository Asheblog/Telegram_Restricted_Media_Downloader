import { useEffect, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Download, Upload, Trash2, Pencil, Clock, Eye, AlertTriangle } from 'lucide-react';
import { api, withTzQuery } from '../api/client';
import type {
  WatchModel,
  WatchEventsResponse,
  WatchDownloadTasksResponse,
  DeferredCaptureModel,
  TaskModel,
} from '../api/types';
import {
  Button,
  Card,
  StatusBadge,
  SegmentedTabs,
  Input,
  Select,
  Textarea,
  Toggle,
  Drawer,
  EmptyState,
  useToast,
} from '../components/ui';
import { formatTime, formatClock } from '../lib/format';
import { useI18n } from '../contexts/I18nContext';
import {
  ARCHIVE_TITLE_SOURCE_OPTIONS,
  PartialWatchCreateError,
  allowedDeferredActions,
  buildWatchPayload,
  createWatchesOneByOne,
  hydrateWatchMediaTypes,
  mediaTypesPayload,
  normalizeCommentDelayFormValue,
  preservedWatchFields,
  sseStatusView,
  setMediaTypesMode,
  toggleMediaType,
  validateCommentDelay,
  validateWatchForm,
  watchDisplayCounts,
  watchMediaTypeOptionsFromSettings,
  type MediaTypesState,
  type WatchMediaTypeOption,
} from './WatchesPage.helpers';

type WatchTab = 'active' | 'download' | 'forward' | 'deferred';

interface WatchDownloadCounts {
  active?: number;
  completed?: number;
  failed?: number;
}

interface WatchDownloadResponse extends WatchDownloadTasksResponse {
  counts?: WatchDownloadCounts;
}

interface SettingsResponseWithModel {
  settings: Record<string, unknown>;
  schema: Record<string, unknown>;
  settings_model?: {
    options?: {
      message_filter_media_types?: Array<{ value: string; label: string } | string>;
    };
  };
}

const EMPTY_MEDIA_TYPES: MediaTypesState = {
  mode: 'inherit',
  selected: [],
  knownOptions: [],
  hasUnknownKeys: false,
};

function eventStatusKind(status: string): 'archive' | 'completed' | 'failed' | 'paused' | 'queued' {
  if (status === 'running') return 'archive';
  if (status === 'pending') return 'queued';
  if (status === 'done' || status === 'success' || status === 'completed') return 'completed';
  if (status === 'failure') return 'failed';
  return 'paused';
}

function deferredStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    pending: '待抓取',
    running: '抓取中',
    done: '已完成',
    cancelled: '已取消',
    failure: '失败',
  };
  return labels[status] || status;
}

const INSPECTOR_PAGE_SIZE = 8;
const EVENT_PAGE_SIZES = [5, INSPECTOR_PAGE_SIZE, 10];

function clampPageOffset(offset: number, total: number, pageSize: number) {
  const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  return Math.min(offset, lastPage * pageSize);
}

function InspectorPager({
  total,
  offset,
  pageSize,
  onOffsetChange,
  onPageSizeChange,
  loadedOnly = false,
}: {
  total: number | undefined;
  offset: number;
  pageSize: number;
  onOffsetChange: (nextOffset: number) => void;
  onPageSizeChange?: (nextSize: number) => void;
  loadedOnly?: boolean;
}) {
  const totalPages = total === undefined ? null : Math.ceil(total / pageSize);
  const currentPage = Math.floor(offset / pageSize) + 1;
  return (
    <div className="border-t border-line-subtle pt-2.5 mt-1 flex flex-wrap items-center justify-between gap-2 text-[12px] text-secondary">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mono" aria-live="polite">
          {totalPages !== null && (
            <>
              {totalPages > 0 && <>第 {currentPage} / {totalPages} 页 · </>}
              {loadedOnly ? '已加载' : '共'} {total} 条
            </>
          )}
        </span>
        {onPageSizeChange && (
          <Select
            aria-label="每页显示条数"
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="max-w-24"
          >
            {EVENT_PAGE_SIZES.map((opt) => (
              <option key={opt} value={opt}>
                {opt} 条/页
              </option>
            ))}
          </Select>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          disabled={offset <= 0}
          onClick={() => onOffsetChange(Math.max(0, offset - pageSize))}
        >
          上一页
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={total === undefined || offset + pageSize >= total}
          onClick={() => onOffsetChange(offset + pageSize)}
        >
          下一页
        </Button>
      </div>
    </div>
  );
}

export function WatchesPage({ sseLive }: { sseLive?: boolean }) {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<WatchTab>('active');
  const [selectedWatchId, setSelectedWatchId] = useState<string | null>(null);
  const [eventFilter, setEventFilter] = useState<'' | 'success' | 'skipped' | 'failure'>('');
  const [eventPageSize, setEventPageSize] = useState(INSPECTOR_PAGE_SIZE);
  const [eventOffset, setEventOffset] = useState(0);
  const [localOffset, setLocalOffset] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingWatch, setEditingWatch] = useState<WatchModel | null>(null);
  const [formError, setFormError] = useState('');
  const [partialCreate, setPartialCreate] = useState<PartialWatchCreateError | null>(null);

  // Form states
  const [formType, setFormType] = useState<'download' | 'forward'>('forward');
  const [sourceLinks, setSourceLinks] = useState('');
  const [targetLink, setTargetLink] = useState('');
  const [includeComment, setIncludeComment] = useState(false);
  const [resolveDeepLink, setResolveDeepLink] = useState(false);
  const [archiveByAuthor, setArchiveByAuthor] = useState(false);
  const [archiveTitleSource, setArchiveTitleSource] = useState('auto');
  const [commentDelay, setCommentDelay] = useState('');
  const [mediaTypes, setMediaTypes] = useState<MediaTypesState>(EMPTY_MEDIA_TYPES);

  const watchesQuery = useQuery({
    queryKey: ['watches'],
    queryFn: () => api.get<{ watches: WatchModel[] }>(withTzQuery('/api/watches')),
    refetchInterval: 20000,
  });

  // Watches are not in App's settings query; fetch the shared settings model options here
  // so new backend media types appear without duplicating a hardcoded list.
  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsResponseWithModel>('/api/settings'),
  });

  const mediaTypeOptions: WatchMediaTypeOption[] = watchMediaTypeOptionsFromSettings(
    settingsQuery.data?.settings_model,
    settingsQuery.data?.schema,
  );
  const mediaTypeOptionValues = mediaTypeOptions.map((option) => option.value);

  const eventsQuery = useQuery({
    queryKey: ['watch-events', selectedWatchId, eventFilter, eventOffset, eventPageSize],
    queryFn: () => {
      const qs = new URLSearchParams({
        limit: String(eventPageSize),
        offset: String(eventOffset),
      });
      if (eventFilter) qs.set('status', eventFilter);
      return api.get<WatchEventsResponse>(
        withTzQuery(
          `/api/watches/${encodeURIComponent(selectedWatchId!)}/events?${qs.toString()}`,
        ),
      );
    },
    enabled: Boolean(selectedWatchId) && (tab === 'active' || tab === 'forward'),
    // Keep this stream's counts available without rendering the previous page's rows.
    placeholderData: (previous, query) => (
      query?.queryKey[1] === selectedWatchId && query.queryKey[2] === eventFilter ? previous : undefined
    ),
    refetchInterval: 10000,
  });

  const eventsTotal = eventsQuery.data?.total;
  const validEventOffset = eventsTotal !== undefined && !eventsQuery.isPlaceholderData
    ? clampPageOffset(eventOffset, eventsTotal, eventPageSize)
    : eventOffset;
  useEffect(() => {
    if (validEventOffset !== eventOffset) setEventOffset(validEventOffset);
  }, [validEventOffset, eventOffset]);
  const eventsLoading = eventsQuery.isPending || eventsQuery.isPlaceholderData || validEventOffset !== eventOffset;

  const downloadTasksQuery = useQuery({
    queryKey: ['watch-download-tasks', selectedWatchId],
    queryFn: () =>
      api.get<WatchDownloadResponse>(
        `/api/watches/${encodeURIComponent(selectedWatchId!)}/download-tasks`,
      ),
    enabled: Boolean(selectedWatchId) && tab === 'download',
    refetchInterval: 10000,
  });

  const deferredQuery = useQuery({
    queryKey: ['watch-deferred', selectedWatchId],
    queryFn: () =>
      api.get<{ captures?: DeferredCaptureModel[] }>(
        `/api/watches/${encodeURIComponent(selectedWatchId!)}/deferred-comments`,
      ),
    enabled: Boolean(selectedWatchId) && tab === 'deferred',
    refetchInterval: 15000,
  });

  const createMutation = useMutation({
    mutationFn: async ({
      payload,
      links,
      isEdit,
    }: {
      payload: Record<string, unknown>;
      links: string[];
      isEdit: boolean;
    }) => {
      if (isEdit && editingWatch) {
        await api.put(`/api/watches/${encodeURIComponent(editingWatch.id)}`, payload);
        return { created: 1, edited: true };
      }
      return createWatchesOneByOne(payload, links, (body) => api.post('/api/watches', body));
    },
    onSuccess: (_result, variables) => {
      setPartialCreate(null);
      notify(variables.isEdit ? '监听规则已更新' : '监听规则已创建', 'success');
      setCreateOpen(false);
      setEditingWatch(null);
      setSourceLinks('');
      setTargetLink('');
      setFormError('');
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
    },
    onError: (e: Error) => {
      if (e instanceof PartialWatchCreateError) {
        setPartialCreate(e);
        // Keep only the uncreated sources so the user can retry without duplicating.
        setSourceLinks(e.remainingSources.join('\n'));
        void queryClient.invalidateQueries({ queryKey: ['watches'] });
        return;
      }
      setFormError(e.message);
      notify(e.message, 'error');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/api/watches/${encodeURIComponent(id)}`),
    onSuccess: () => {
      notify('监听已删除', 'success');
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const deferredActionMutation = useMutation({
    mutationFn: ({
      watchId,
      captureId,
      action,
    }: {
      watchId: string;
      captureId: number;
      action: 'cancel' | 'run-now' | 'retry';
    }) => api.post(`/api/watches/${encodeURIComponent(watchId)}/deferred-comments/${captureId}/${action}`, {}),
    onSuccess: () => {
      notify('延迟抓取操作已提交', 'success');
      void queryClient.invalidateQueries({ queryKey: ['watch-deferred'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const watches = watchesQuery.data?.watches ?? [];
  const forwardWatches = watches.filter((w) => w.type === 'forward');
  const downloadWatches = watches.filter((w) => w.type === 'download');
  const shownWatches =
    tab === 'download' ? downloadWatches : tab === 'forward' ? forwardWatches : watches;
  const selectedWatch = watches.find((w) => w.id === selectedWatchId) ?? null;
  const sseBadge = sseStatusView(sseLive);

  function selectWatch(id: string | null) {
    if (id === selectedWatchId) return;
    setSelectedWatchId(id);
    setEventOffset(0);
    setLocalOffset(0);
  }

  function resetFormStates() {
    setFormType('forward');
    setSourceLinks('');
    setTargetLink('');
    setIncludeComment(false);
    setResolveDeepLink(false);
    setArchiveByAuthor(false);
    setArchiveTitleSource('auto');
    setCommentDelay('');
    setMediaTypes(EMPTY_MEDIA_TYPES);
    setFormError('');
    setPartialCreate(null);
  }

  function openCreateDrawer() {
    setEditingWatch(null);
    resetFormStates();
    setMediaTypes({
      mode: 'inherit',
      selected: [],
      knownOptions: mediaTypeOptionValues,
      hasUnknownKeys: false,
    });
    setCreateOpen(true);
  }

  function openEditDrawer(w: WatchModel) {
    if (w.type !== 'forward') {
      notify('下载监听仅支持从设置页或配置维护，当前不支持在页面编辑', 'warning');
      return;
    }
    setEditingWatch(w);
    setFormType('forward');
    setSourceLinks(w.source_link || '');
    setTargetLink(w.target_link || '');
    setIncludeComment(Boolean(w.include_comment));
    setResolveDeepLink(Boolean(w.resolve_deep_link));
    setArchiveByAuthor(Boolean(w.archive_by_author));
    setCommentDelay(normalizeCommentDelayFormValue(w.comment_delay_minutes));
    const preserved = preservedWatchFields(w);
    setArchiveTitleSource(preserved.archiveTitleSource);
    setMediaTypes(hydrateWatchMediaTypes(preserved.mediaTypes, mediaTypeOptionValues));
    setFormError('');
    setPartialCreate(null);
    setCreateOpen(true);
  }

  function handleSaveWatch() {
    const links = sourceLinks
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const validation =
      validateWatchForm(formType, links[0] || '', targetLink, Boolean(editingWatch), links.length) ||
      validateCommentDelay(commentDelay, includeComment);
    if (validation) {
      setFormError(validation);
      notify(validation, 'warning');
      return;
    }
    setFormError('');
    setPartialCreate(null);
    const hydratedMediaTypes = hydrateWatchMediaTypes(mediaTypes, mediaTypeOptionValues);
    const payload = buildWatchPayload({
      formType,
      sourceLink: links[0],
      sourceLinks: links,
      targetLink: targetLink.trim(),
      includeComment,
      resolveDeepLink,
      archiveByAuthor,
      archiveTitleSource,
      commentDelay,
      mediaTypes: hydratedMediaTypes,
    });
    createMutation.mutate({ payload, links, isEdit: Boolean(editingWatch) });
  }

  async function handleExportForward() {
    try {
      const resp = await fetch('/api/watches/forward/export', { credentials: 'same-origin' });
      if (!resp.ok) throw new Error('导出失败');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'forward-watches.json';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }

  async function handleImportForward(file: File) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await api.post('/api/watches/forward/import', parsed);
      notify('监听转发备份已导入', 'success');
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }

  const downloadCounts = downloadTasksQuery.data?.counts;
  const deferredCaptures = deferredQuery.data?.captures ?? [];
  const allDownloadTasks = downloadTasksQuery.data?.tasks ?? [];
  const deferredTotal = deferredCaptures.length;
  const downloadTotal = allDownloadTasks.length;
  const localTotal = tab === 'download' ? downloadTotal : deferredTotal;
  const validLocalOffset = clampPageOffset(localOffset, localTotal, INSPECTOR_PAGE_SIZE);
  useEffect(() => {
    if (validLocalOffset !== localOffset) setLocalOffset(validLocalOffset);
  }, [validLocalOffset, localOffset]);
  const localEnd = validLocalOffset + INSPECTOR_PAGE_SIZE;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">{t('navWatches')}</h1>
          <p className="text-[12px] text-secondary mt-0.5">
            {t('watchesSubtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportForward(f);
              e.target.value = '';
            }}
          />
          <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
            <Upload className="w-3.5 h-3.5" />
            {t('importJson')}
          </Button>
          <Button variant="secondary" onClick={() => void handleExportForward()}>
            <Download className="w-3.5 h-3.5" />
            {t('exportJson')}
          </Button>
          <Button variant="primary" onClick={openCreateDrawer}>
            <Plus className="w-4 h-4" />
            {t('newWatch')}
          </Button>
        </div>
      </div>

      <SegmentedTabs<WatchTab>
        value={tab}
        onChange={(nextTab) => {
          if (nextTab === tab) return;
          setTab(nextTab);
          setLocalOffset(0);
        }}
        items={[
          { key: 'active', label: t('tabActiveWatches'), badge: watches.length },
          { key: 'download', label: t('tabWatchDownload'), badge: downloadWatches.length },
          { key: 'forward', label: t('tabWatchForward'), badge: forwardWatches.length },
          { key: 'deferred', label: t('tabDeferredQueue') },
        ]}
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Left Master Table */}
        <div className="xl:col-span-8 min-w-0">
          <Card padded={false} className="overflow-hidden">
            {shownWatches.length === 0 ? (
              <EmptyState
                title={t('emptyWatchesTitle')}
                description={t('emptyWatchesDesc')}
              />
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-subtle text-[12px] text-muted">
                        <th className="py-2.5 px-3 font-normal whitespace-nowrap">{t('colType')}</th>
                        <th className="py-2.5 px-2.5 font-normal">{t('colSourceChannel')}</th>
                        <th className="py-2.5 px-2.5 font-normal">{t('colTarget')}</th>
                        <th className="py-2.5 px-2.5 font-normal whitespace-nowrap">{t('colStatus')}</th>
                        <th className="py-2.5 px-2.5 font-normal whitespace-nowrap">{t('colStats')}</th>
                        <th className="py-2.5 px-3 font-normal text-right whitespace-nowrap">{t('colActions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownWatches.map((w, idx) => {
                        const selected = w.id === selectedWatchId;
                        const rawWatch = w as WatchModel & {
                          today_count?: number;
                          event_count?: number;
                          deferred_comment_count?: number;
                          download_queue_count?: number;
                          download_completed_count?: number;
                        };
                        const counts = watchDisplayCounts(rawWatch);
                        const canEdit = w.type === 'forward';
                        return (
                          <tr
                            key={w.id}
                            onClick={() => selectWatch(w.id)}
                            className={`border-t border-line-subtle cursor-pointer transition-colors ${
                              selected
                                ? 'bg-accent-soft'
                                : idx % 2 === 1
                                  ? 'bg-subtle/40 hover:bg-subtle'
                                  : 'hover:bg-subtle/70'
                            }`}
                          >
                            <td className="py-2.5 px-3 text-[12px] whitespace-nowrap">
                              <span className={w.type === 'forward' ? 'text-accent' : 'text-[var(--color-status-archive-text)]'}>
                                {w.type === 'forward' ? t('tabWatchForward') : t('tabWatchDownload')}
                              </span>
                            </td>
                            <td
                              title={w.source_link}
                              className="py-2.5 px-2.5 max-w-[170px] truncate text-[13px] font-medium text-primary"
                            >
                              {w.source_link.replace(/^https?:\/\//, '')}
                            </td>
                            <td
                              title={w.target_link}
                              className="py-2.5 px-2.5 text-[12px] text-secondary truncate max-w-[130px]"
                            >
                              {(w.target_link || (w.type === 'download' ? 'Local' : '—')).replace(/^https?:\/\//, '')}
                            </td>
                            <td className="py-2.5 px-2.5 whitespace-nowrap">
                              <StatusBadge status={w.status} />
                            </td>
                            <td className="py-2.5 px-2.5 mono text-[12px] text-secondary whitespace-nowrap">
                              <div>{counts.primary}</div>
                              <div className="text-[11px] text-muted">{counts.detail}</div>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={!canEdit}
                                  title={canEdit ? t('edit') : 'Download watch cannot be edited'}
                                  onClick={() => openEditDrawer(w)}
                                >
                                  <Pencil className="w-3 h-3" />
                                  {t('edit')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => deleteMutation.mutate(w.id)}
                                  title={t('delete')}
                                  aria-label={t('delete')}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="md:hidden divide-y divide-line-subtle">
                  {shownWatches.map((w) => {
                    const selected = w.id === selectedWatchId;
                    const rawWatch = w as WatchModel & {
                      today_count?: number;
                      event_count?: number;
                      deferred_comment_count?: number;
                      download_queue_count?: number;
                      download_completed_count?: number;
                    };
                    const counts = watchDisplayCounts(rawWatch);
                    const canEdit = w.type === 'forward';
                    return (
                      <div
                        key={w.id}
                        onClick={() => selectWatch(w.id)}
                        className={`p-3 space-y-2 cursor-pointer transition-colors ${
                          selected ? 'bg-accent-soft' : 'bg-sidebar'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className={`text-[11px] font-medium shrink-0 ${w.type === 'forward' ? 'text-accent' : 'text-[var(--color-status-archive-text)]'}`}>
                              {w.type === 'forward' ? t('tabWatchForward') : t('tabWatchDownload')}
                            </span>
                            <span className="text-[13px] font-medium text-primary truncate">{w.source_link}</span>
                          </div>
                          <StatusBadge status={w.status} />
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[12px] text-secondary">
                          <span className="truncate">
                            {w.target_link || (w.type === 'download' ? 'Local' : '—')}
                          </span>
                          <span className="mono shrink-0">{counts.primary}</span>
                        </div>
                        <div className="flex items-center justify-end gap-1.5 pt-1" onClick={(e) => e.stopPropagation()}>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={!canEdit}
                            title={canEdit ? t('edit') : 'Download watch cannot be edited'}
                            onClick={() => openEditDrawer(w)}
                          >
                            <Pencil className="w-3 h-3" />
                            {t('edit')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => deleteMutation.mutate(w.id)}
                            title={t('delete')}
                            aria-label={t('delete')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </Card>
        </div>

        {/* Right Inspector */}
        <div className="xl:col-span-4 min-w-0">
          <Card className="space-y-3 h-full flex flex-col">
            {tab === 'deferred' ? (
              <>
                <div className="flex items-center justify-between">
                  <h2 className="text-[15px] font-semibold flex items-center gap-2">
                    <Clock className="w-4 h-4 text-[var(--color-status-archive-text)]" />
                    {t('deferredQueueTitle')}
                  </h2>
                  {selectedWatchId && (
                    <Button size="sm" variant="ghost" onClick={() => selectWatch(null)}>
                      {t('cancel')}
                    </Button>
                  )}
                </div>
                {!selectedWatchId ? (
                  <div className="py-10 text-center text-[13px] text-muted">
                    {t('selectWatchHint')}
                  </div>
                ) : (
                  <div className="space-y-2 overflow-y-auto">
                    {deferredQuery.isError ? (
                      <div className="py-8 text-center text-[13px] text-[var(--color-status-danger-text)]">
                        读取延迟队列失败：{(deferredQuery.error as Error).message}
                      </div>
                    ) : deferredCaptures.length === 0 ? (
                      <div className="py-8 text-center text-[13px] text-muted">
                        该监听暂无延迟抓取队列
                      </div>
                    ) : (
                      deferredCaptures.slice(validLocalOffset, localEnd).map((cap) => {
                        const actions = allowedDeferredActions(cap.status);
                        return (
                          <div key={cap.id} className="rounded-[8px] bg-subtle p-2.5 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="mono text-[12px] text-accent">
                                #{cap.source_message_id}
                              </span>
                              <StatusBadge
                                kind={eventStatusKind(cap.status)}
                                label={deferredStatusLabel(cap.status)}
                              />
                            </div>
                            <div className="text-[12px] text-secondary">
                              计划时间：{formatTime(new Date(cap.due_at * 1000).toISOString())}
                            </div>
                            {cap.error_message && (
                              <div className="text-[12px] text-[var(--color-status-danger-text)]">
                                {cap.error_message}
                              </div>
                            )}
                            {actions.length > 0 && (
                              <div className="flex gap-1.5 justify-end pt-1">
                                {actions.includes('run-now') && (
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    disabled={deferredActionMutation.isPending}
                                    onClick={() =>
                                      deferredActionMutation.mutate({
                                        watchId: cap.watch_id,
                                        captureId: cap.id,
                                        action: 'run-now',
                                      })
                                    }
                                  >
                                    立即抓取
                                  </Button>
                                )}
                                {actions.includes('retry') && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={deferredActionMutation.isPending}
                                    onClick={() =>
                                      deferredActionMutation.mutate({
                                        watchId: cap.watch_id,
                                        captureId: cap.id,
                                        action: 'retry',
                                      })
                                    }
                                  >
                                    重试
                                  </Button>
                                )}
                                {actions.includes('cancel') && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={deferredActionMutation.isPending}
                                    onClick={() =>
                                      deferredActionMutation.mutate({
                                        watchId: cap.watch_id,
                                        captureId: cap.id,
                                        action: 'cancel',
                                      })
                                    }
                                  >
                                    取消
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                    {!deferredQuery.isError && deferredTotal > INSPECTOR_PAGE_SIZE && (
                      <InspectorPager
                        total={deferredTotal}
                        offset={validLocalOffset}
                        pageSize={INSPECTOR_PAGE_SIZE}
                        onOffsetChange={setLocalOffset}
                        loadedOnly
                      />
                    )}
                  </div>
                )}
              </>
            ) : tab === 'download' ? (
              <>
                <h2 className="text-[15px] font-semibold">
                  {t('watchDownloadTasksTitle')} {selectedWatch ? `· ${selectedWatch.source_link}` : ''}
                </h2>
                {!selectedWatchId ? (
                  <div className="py-10 text-center text-[13px] text-muted">
                    {t('selectWatchHint')}
                  </div>
                ) : (
                  <div className="space-y-2 overflow-y-auto">
                    {downloadCounts && (
                      <div className="text-[12px] text-secondary mono">
                        进行/排队 {downloadCounts.active ?? 0} · 完成 {downloadCounts.completed ?? 0} · 失败{' '}
                        {downloadCounts.failed ?? 0}
                      </div>
                    )}
                    {downloadTasksQuery.isError ? (
                      <div className="py-8 text-center text-[13px] text-[var(--color-status-danger-text)]">
                        读取下载任务失败：{(downloadTasksQuery.error as Error).message}
                      </div>
                    ) : allDownloadTasks.length === 0 ? (
                      <div className="py-8 text-center text-[13px] text-muted">暂无关联下载任务</div>
                    ) : (
                      allDownloadTasks.slice(validLocalOffset, localEnd).map((t: TaskModel) => (
                        <div key={t.id} className="rounded-[8px] bg-subtle p-2.5 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="mono text-[12px] text-accent">#{t.id}</span>
                            <StatusBadge status={t.status} />
                          </div>
                          <div className="text-[12px] text-primary truncate">{t.display_file_name || t.source_link}</div>
                          <div className="mono text-[11px] text-muted">
                            {t.completed_items} / {t.total_items} · {formatTime(t.updated_at)}
                          </div>
                        </div>
                      ))
                    )}
                    {!downloadTasksQuery.isError && downloadTotal > INSPECTOR_PAGE_SIZE && (
                      <InspectorPager
                        total={downloadTotal}
                        offset={validLocalOffset}
                        pageSize={INSPECTOR_PAGE_SIZE}
                        onOffsetChange={setLocalOffset}
                        loadedOnly
                      />
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold truncate">
                    {selectedWatch ? `${t('watchEventStreamTitle')} · ${selectedWatch.source_link}` : t('watchEventStreamTitle')}
                  </h2>
                  <span
                    className={`text-[11px] whitespace-nowrap ${
                      sseBadge.state === 'live'
                        ? 'text-[var(--color-status-success-text)]'
                        : sseBadge.state === 'offline'
                          ? 'text-[var(--color-status-warning-text)]'
                          : 'text-muted'
                    }`}
                  >
                    {sseBadge.text}
                  </span>
                </div>
                {!selectedWatchId ? (
                  <div className="py-12 text-center text-[13px] text-muted flex flex-col items-center gap-2">
                    <Eye className="w-6 h-6 opacity-50" />
                    {t('selectWatchEventsHint')}
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          ['', t('filterAll')],
                          ['success', t('filterSuccess')],
                          ['skipped', t('filterSkipped')],
                          ['failure', t('filterFailed')],
                        ] as const
                      ).map(([k, lbl]) => {
                        const count =
                          k === ''
                            ? eventsQuery.data?.status_counts?.all ?? eventsQuery.data?.total
                            : eventsQuery.data?.status_counts?.[k];
                        return (
                          <button
                            key={k || 'all'}
                            type="button"
                            aria-pressed={eventFilter === k}
                            onClick={() => {
                              if (eventFilter === k) return;
                              setEventFilter(k);
                              setEventOffset(0);
                            }}
                            className={
                              eventFilter === k
                                ? 'px-2.5 py-1 rounded-full text-[12px] bg-brand text-white cursor-pointer'
                                : 'px-2.5 py-1 rounded-full text-[12px] bg-subtle text-secondary hover:text-primary cursor-pointer'
                            }
                          >
                            {lbl}
                            {count !== undefined ? ` ${count}` : ''}
                          </button>
                        );
                      })}
                    </div>
                    <div className="space-y-1.5 overflow-y-auto flex-1">
                      {eventsQuery.isError ? (
                        <div className="py-8 text-center text-[13px] text-[var(--color-status-danger-text)]">
                          读取事件流失败：{(eventsQuery.error as Error).message}
                        </div>
                      ) : eventsLoading ? (
                        <div role="status" className="py-8 text-center text-[13px] text-muted">正在读取事件流…</div>
                      ) : (eventsQuery.data?.events ?? []).length === 0 ? (
                        <div className="py-8 text-center text-[13px] text-muted">暂无事件记录</div>
                      ) : (
                        (eventsQuery.data?.events ?? []).map((ev) => (
                          <div key={ev.id} className="rounded-[8px] bg-subtle px-2.5 py-2 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="mono text-[12px] text-accent">
                                  #{ev.source_message_id ?? ev.id}
                                </span>
                                <span className="mono text-[11px] text-muted">
                                  {formatClock(ev.created_at)}
                                </span>
                              </div>
                              <StatusBadge status={ev.status} />
                            </div>
                            <div className="text-[12px] text-secondary wrap-anywhere">{ev.message}</div>
                          </div>
                        ))
                      )}
                    </div>
                    <InspectorPager
                      total={eventsQuery.isError ? undefined : eventsTotal}
                      offset={validEventOffset}
                      pageSize={eventPageSize}
                      onPageSizeChange={(nextSize) => {
                        setEventPageSize(nextSize);
                        setEventOffset(0);
                      }}
                      onOffsetChange={setEventOffset}
                    />
                  </>
                )}
              </>
            )}
          </Card>
        </div>
      </div>

      {/* Create / Edit Drawer */}
      <Drawer
        open={createOpen}
        title={editingWatch ? '编辑监听规则' : '新建实时监听'}
        widthClass="max-w-[480px]"
        onClose={() => {
          setCreateOpen(false);
          setEditingWatch(null);
          setFormError('');
        }}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setCreateOpen(false);
                setEditingWatch(null);
                setFormError('');
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              disabled={createMutation.isPending}
              onClick={handleSaveWatch}
            >
              {editingWatch ? '保存修改' : '创建监听'}
            </Button>
          </>
        }
      >
        {formError && (
          <div className="flex items-start gap-2 rounded-[8px] border border-[var(--color-status-danger-text)]/40 bg-[var(--color-status-danger-bg)] px-3 py-2 text-[12px] text-[var(--color-status-danger-text)]">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span className="break-words">{formError}</span>
          </div>
        )}
        {partialCreate && (
          <div className="flex items-start gap-2 rounded-[8px] border border-[var(--color-status-warning-text)]/40 bg-[var(--color-status-warning-bg)] px-3 py-2 text-[12px] text-[var(--color-status-warning-text)]">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span className="break-words">{partialCreate.message}。已保留未创建来源，可直接重试。</span>
          </div>
        )}
        <div className="space-y-1.5">
          <label htmlFor="watch-form-type" className="text-[12px] text-secondary">
            监听类型
          </label>
          <Select
            id="watch-form-type"
            value={formType}
            disabled={Boolean(editingWatch)}
            onChange={(e) => setFormType(e.target.value as 'download' | 'forward')}
          >
            <option value="forward">监听转发（实时转发到 PikPak / 目标频道）</option>
            <option value="download">监听下载（实时下载到本地）</option>
          </Select>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="watch-form-sources" className="text-[12px] text-secondary">
            来源频道链接（每行一个{editingWatch ? '，编辑仅支持单个来源' : ''}）
          </label>
          <Textarea
            id="watch-form-sources"
            rows={4}
            value={sourceLinks}
            onChange={(e) => setSourceLinks(e.target.value)}
            placeholder="https://t.me/channel_name"
          />
        </div>
        {formType === 'forward' && (
          <div className="space-y-1.5">
            <label htmlFor="watch-form-target" className="text-[12px] text-secondary">
              目标频道链接
            </label>
            <Input
              id="watch-form-target"
              value={targetLink}
              onChange={(e) => setTargetLink(e.target.value)}
              placeholder="https://t.me/pikpak_bot"
            />
          </div>
        )}
        <div className="rounded-[8px] border border-line p-3 space-y-2.5">
          {formType === 'forward' && (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px]">包含评论区（延迟抓取）</span>
                <Toggle checked={includeComment} onChange={setIncludeComment} label="包含评论区" />
              </div>
              {includeComment && (
                <div className="space-y-1">
                  <label htmlFor="watch-form-delay" className="text-[12px] text-secondary">
                    延迟分钟数（0–1440；留空继承全局设置）
                  </label>
                  <Input
                    id="watch-form-delay"
                    type="number"
                    min={0}
                    max={1440}
                    step={1}
                    value={commentDelay}
                    onChange={(e) => setCommentDelay(e.target.value)}
                    placeholder="继承全局设置"
                    className="mono"
                  />
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px]">深链取片（StartBot 解析）</span>
                <Toggle checked={resolveDeepLink} onChange={setResolveDeepLink} label="深链取片" />
              </div>
            </>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px]">按作者归档</span>
            <Toggle checked={archiveByAuthor} onChange={setArchiveByAuthor} label="按作者归档" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="watch-form-title-source" className="text-[12px] text-secondary">
              归档标题来源
            </label>
            <Select
              id="watch-form-title-source"
              value={archiveTitleSource}
              onChange={(e) => setArchiveTitleSource(e.target.value)}
            >
              {ARCHIVE_TITLE_SOURCE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <p className="text-[11px] text-muted leading-normal">
              控制叶子目录摘要优先取标题、标签或正文，与按作者归档独立。
            </p>
          </div>
          <div className="space-y-2 border-t border-line pt-2.5">
            <div className="text-[12px] text-secondary">媒体类型允许范围</div>
            <div className="flex flex-wrap gap-2">
              {(['inherit', 'custom'] as const).map((mode) => (
                <label key={mode} className="inline-flex items-center gap-1.5 text-[12px] text-primary cursor-pointer">
                  <input
                    type="radio"
                    name="watch-media-types-mode"
                    value={mode}
                    checked={mediaTypes.mode === mode}
                    onChange={() => setMediaTypes((prev) => setMediaTypesMode(prev, mode))}
                  />
                  {mode === 'inherit' ? '继承全局设置' : '仅接收指定类型'}
                </label>
              ))}
            </div>
            {mediaTypes.mode === 'custom' && (
              <>
                <div className="flex flex-wrap gap-2" role="group" aria-label="媒体类型">
                  {mediaTypeOptions.map((option) => {
                    const active = mediaTypes.selected.includes(option.value);
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setMediaTypes((prev) => toggleMediaType(prev, option.value, !active))
                        }
                        className={
                          active
                            ? 'px-2.5 py-1 rounded-full text-[12px] bg-brand text-white mono cursor-pointer'
                            : 'px-2.5 py-1 rounded-full text-[12px] bg-subtle text-secondary hover:text-primary mono cursor-pointer'
                        }
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
                {mediaTypes.hasUnknownKeys && (
                  <p className="text-[11px] text-muted leading-normal">
                    原规则还包含当前选择器未展示的媒体类型键，保存时会原样保留。
                  </p>
                )}
                <p className="text-[11px] text-muted leading-normal">
                  当前保存：{Object.entries(mediaTypesPayload(mediaTypes) || {}).filter(([, on]) => on).map(([k]) => k).join('、') || '无（全部类型均被关闭）'}
                </p>
              </>
            )}
          </div>
        </div>
      </Drawer>
    </div>
  );
}
