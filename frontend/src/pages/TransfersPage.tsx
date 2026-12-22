import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Plus,
  RefreshCw,
  Pause,
  Play,
  Trash2,
  Search,
  Download,
  Upload,
  History,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  TasksResponse,
  TaskModel,
  TaskDetailResponse,
  WatchInlineTasksResponse,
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
  ProgressBar,
  EmptyState,
  useToast,
} from '../components/ui';
import { formatTime, formatBytes } from '../lib/format';
import { describeItemProgress, describeTaskProgress } from '../lib/taskProgress';
import { useI18n, useMessage } from '../contexts/I18nContext';

type TransferSubTab = 'tasks' | 'watch-fallback' | 'channel-download' | 'upload' | 'operations';

type OperationStatus = 'pending' | 'running' | 'success' | 'failure';

interface OperationRecord {
  id: string;
  type: 'channel_download' | 'upload' | string;
  status: OperationStatus | string;
  payload?: Record<string, unknown> | null;
  error_message?: string | null;
  created_at?: string;
  updated_at?: string;
}

interface OperationListResponse {
  operations: OperationRecord[];
}

const MEDIA_TYPE_OPTIONS = [
  { key: 'video', labelKey: 'mediaTypeVideo' },
  { key: 'photo', labelKey: 'mediaTypePhoto' },
  { key: 'live_photo', labelKey: 'mediaTypeLivePhoto' },
  { key: 'audio', labelKey: 'mediaTypeAudio' },
  { key: 'document', labelKey: 'mediaTypeDocument' },
  { key: 'voice', labelKey: 'mediaTypeVoice' },
  { key: 'text', labelKey: 'mediaTypeText' },
  { key: 'animation', labelKey: 'mediaTypeAnimation' },
  { key: 'video_note', labelKey: 'mediaTypeVideoNote' },
] as const;

type MediaTypeKey = (typeof MEDIA_TYPE_OPTIONS)[number]['key'];
type MediaTypeSelection = Record<MediaTypeKey, boolean>;

const ALL_MEDIA_TYPES: MediaTypeSelection = {
  video: true,
  photo: true,
  live_photo: true,
  audio: true,
  document: true,
  voice: true,
  text: true,
  animation: true,
  video_note: true,
};

const OPERATION_TYPE_LABEL_KEYS: Record<string, string> = {
  channel_download: 'operationChannelDownload',
  upload: 'operationUpload',
};

function operationTarget(op: OperationRecord): string {
  if (op.type === 'channel_download') return String(op.payload?.chat_link || '');
  if (op.type === 'upload') return String(op.payload?.path || '');
  return '';
}

interface RangeErrors {
  start?: string;
  end?: string;
}

function parseTopicIds(raw: string): { ids: number[] | null; invalid: boolean } {
  const tokens = raw.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
  if (!tokens.length) return { ids: null, invalid: false };
  const values = new Set<number>();
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) return { ids: null, invalid: true };
    const parsed = Number(token);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return { ids: null, invalid: true };
    values.add(parsed);
  }
  return { ids: Array.from(values).sort((a, b) => a - b), invalid: false };
}

function validateMessageRange(
  startRaw: string,
  endRaw: string,
  t: (key: string, fallback?: string) => string,
): RangeErrors {
  const start = startRaw.trim();
  const end = endRaw.trim();
  if (!start && !end) return {};
  if (!start || !end) {
    return {
      ...(start ? {} : { start: t('transferRangeStartPair') }),
      ...(end ? {} : { end: t('transferRangeEndPair') }),
    };
  }
  const errors: RangeErrors = {};
  if (!/^\d+$/.test(start) || Number(start) <= 0) {
    errors.start = t('transferRangeStartPositive');
  }
  if (!/^\d+$/.test(end) || Number(end) <= 0) {
    errors.end = t('transferRangeEndPositive');
  }
  if (!errors.start && !errors.end && Number(end) < Number(start)) {
    errors.end = t('transferRangeEndOrder');
  }
  return errors;
}

export function TransfersPage({ initialTab = 'tasks' }: { initialTab?: TransferSubTab }) {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { lang, t } = useI18n();
  const fmt = useMessage();
  const [tab, setTab] = useState<TransferSubTab>(initialTab);
  const [statusFilter, setStatusFilter] = useState<'all' | 'running' | 'paused' | 'failed' | 'completed'>('all');
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [detailTaskId, setDetailTaskId] = useState<number | null>(null);

  // Create transfer form
  const [sourceLink, setSourceLink] = useState('');
  const [targetProfile, setTargetProfile] = useState('pikpak');
  const [targetLink, setTargetLink] = useState('https://t.me/pikpak_bot');
  const [startId, setStartId] = useState('');
  const [endId, setEndId] = useState('');
  const [topicIds, setTopicIds] = useState('');
  const [topicIdsError, setTopicIdsError] = useState('');
  const [includeComment, setIncludeComment] = useState(false);
  const [resolveDeepLink, setResolveDeepLink] = useState(false);
  const [archiveByAuthor, setArchiveByAuthor] = useState(false);
  const [archiveTitleSource, setArchiveTitleSource] = useState('auto');
  const [mediaTypesMode, setMediaTypesMode] = useState<'inherit' | 'custom'>('inherit');
  const [mediaTypeSelection, setMediaTypeSelection] = useState<MediaTypeSelection>(ALL_MEDIA_TYPES);
  const [rangeErrors, setRangeErrors] = useState<RangeErrors>({});

  // Channel download form
  const [dlLinks, setDlLinks] = useState('');
  const [dlStartTime, setDlStartTime] = useState('');
  const [dlEndTime, setDlEndTime] = useState('');
  const [dlKeywords, setDlKeywords] = useState('');
  const [dlComment, setDlComment] = useState(false);

  // Upload form
  const [upLocalPath, setUpLocalPath] = useState('');
  const [upTargetLink, setUpTargetLink] = useState('');
  const [upRecursive, setUpRecursive] = useState(true);

  const tasksQuery = useQuery({
    queryKey: ['tasks'],
    queryFn: () => api.get<TasksResponse>('/api/tasks'),
    refetchInterval: 15000,
  });

  const watchInlineQuery = useQuery({
    queryKey: ['tasks', 'watch-inline'],
    queryFn: () =>
      api.get<WatchInlineTasksResponse>('/api/tasks?execution_mode=watch_inline&limit=100'),
    enabled: tab === 'watch-fallback',
    refetchInterval: 5000,
  });

  const opsQuery = useQuery({
    queryKey: ['operations'],
    queryFn: () => api.get<OperationListResponse>('/api/operations'),
    enabled: tab === 'operations',
  });

  const detailQuery = useQuery({
    queryKey: ['task-detail', detailTaskId],
    queryFn: () => api.get<TaskDetailResponse>(`/api/tasks/${detailTaskId}?items_limit=200&events_limit=100`),
    enabled: detailTaskId !== null,
  });

  const createMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post<{ task_id: number }>('/api/tasks', body),
    onSuccess: (res) => {
      notify(fmt('taskCreatedToast', { id: res.task_id }), 'success');
      setCreateOpen(false);
      setSourceLink('');
      setStartId('');
      setEndId('');
      setTopicIds('');
      setTopicIdsError('');
      setArchiveTitleSource('auto');
      setMediaTypesMode('inherit');
      setMediaTypeSelection(ALL_MEDIA_TYPES);
      setRangeErrors({});
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const actionMutation = useMutation({
    mutationFn: ({ id, action }: { id: number; action: string }) =>
      api.post(`/api/tasks/${id}/${action}`, {}),
    onSuccess: (_d, vars) => {
      notify(fmt('taskActionToast', { id: vars.id, action: vars.action }), 'success');
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
      void queryClient.invalidateQueries({ queryKey: ['task-detail', vars.id] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.delete(`/api/tasks/${id}`),
    onSuccess: (_d, id) => {
      notify(fmt('taskDeletedToast', { id }), 'success');
      if (detailTaskId === id) setDetailTaskId(null);
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const channelDlMutation = useMutation({
    mutationFn: async (body: {
      links: string[];
      keywords: string[];
      include_comment: boolean;
      date_range: { enabled: boolean; start_date?: string; end_date?: string };
    }) => {
      let created = 0;
      for (const chatLink of body.links) {
        await api.post('/api/channel-downloads', {
          chat_link: chatLink,
          keywords: body.keywords,
          include_comment: body.include_comment,
          date_range: body.date_range,
        });
        created += 1;
      }
      return { created };
    },
    onSuccess: (res) => {
      notify(fmt('notifyDlSubmitted', { count: res.created }), 'success');
      setDlLinks('');
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const uploadMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post('/api/uploads', body),
    onSuccess: () => {
      notify(t('notifyUploadSubmitted'), 'success');
      setUpLocalPath('');
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const tasks = tasksQuery.data?.tasks ?? [];
  const taskStats = tasksQuery.data?.task_stats;
  const watchInlineStats = tasksQuery.data?.watch_inline_stats;
  const watchFallbackTasks = watchInlineQuery.data?.tasks ?? [];
  const watchFallbackCounts = watchInlineQuery.data?.counts ?? watchInlineStats;

  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      if (statusFilter === 'running' && t.status !== 'running' && t.status !== 'pending') return false;
      if (statusFilter === 'paused' && t.status !== 'paused' && t.status !== 'pausing') return false;
      if (statusFilter === 'failed' && t.status !== 'failure') return false;
      if (statusFilter === 'completed' && t.status !== 'success' && t.status !== 'skipped') return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${t.id} ${t.source_link} ${t.target_link} ${t.display_file_name} ${t.target_profile}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, statusFilter, search]);

  const filteredWatchFallbackTasks = useMemo(() => {
    return watchFallbackTasks.filter((t) => {
      if (statusFilter === 'running' && t.status !== 'running' && t.status !== 'pending') return false;
      if (statusFilter === 'paused' && t.status !== 'paused' && t.status !== 'pausing') return false;
      if (statusFilter === 'failed' && t.status !== 'failure') return false;
      if (statusFilter === 'completed' && t.status !== 'success' && t.status !== 'skipped') return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${t.id} ${t.source_link} ${t.target_link} ${t.display_file_name} ${t.target_profile} ${t.watch_id || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [watchFallbackTasks, statusFilter, search]);

  function handleSubmitCreate() {
    const errors = validateMessageRange(startId, endId, t);
    setRangeErrors(errors);
    const parsedTopics = parseTopicIds(topicIds);
    if (parsedTopics.invalid) {
      setTopicIdsError(t('topicIdsInvalid'));
    } else {
      setTopicIdsError('');
    }
    if (errors.start || errors.end || parsedTopics.invalid) return;
    const start = startId.trim();
    const end = endId.trim();
    const payload: Record<string, unknown> = {
      source_link: sourceLink.trim(),
      target_profile: targetProfile,
      target_link: targetLink.trim(),
      include_comment: includeComment,
      resolve_deep_link: resolveDeepLink,
      archive_by_author: archiveByAuthor,
      archive_title_source: archiveTitleSource,
      media_types: mediaTypesMode === 'custom' ? mediaTypeSelection : null,
      topic_ids: parsedTopics.ids,
      start_id: start ? Number(start) : null,
      end_id: end ? Number(end) : null,
    };
    createMutation.mutate(payload);
  }

  const detail = detailQuery.data;
  const detailProgress = detail ? describeTaskProgress(detail.task, lang) : null;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">{t('navTransfers')}</h1>
          <p className="text-[12px] text-secondary mt-0.5">
            {t('transfersSubtitle')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => void queryClient.invalidateQueries()}>
            <RefreshCw className="w-3.5 h-3.5" />
            {t('refresh')}
          </Button>
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            <Plus className="w-4 h-4" />
            {t('newTransferTask')}
          </Button>
        </div>
      </div>

      <SegmentedTabs<TransferSubTab>
        value={tab}
        onChange={setTab}
        items={[
          { key: 'tasks', label: t('tabTransferTasks'), badge: tasks.length },
          { key: 'watch-fallback', label: t('tabWatchFallback'), badge: watchInlineStats?.total || undefined },
          { key: 'channel-download', label: t('tabChannelDownload') },
          { key: 'upload', label: t('tabLocalUpload') },
          { key: 'operations', label: t('tabOperationHistory') },
        ]}
      />

      {tab === 'tasks' && (
        <>
          {/* Filter Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', fmt('transfersFilterAll', { count: taskStats?.total_tasks ?? tasks.length })],
                  ['running', fmt('transfersFilterRunning', { count: (taskStats?.running_tasks ?? 0) + (taskStats?.pending_tasks ?? 0) })],
                  ['paused', fmt('transfersFilterPaused', { count: taskStats?.paused_tasks ?? 0 })],
                  ['failed', fmt('transfersFilterFailed', { count: taskStats?.failed_tasks ?? 0 })],
                  ['completed', fmt('transfersFilterCompleted', { count: taskStats?.completed_tasks ?? 0 })],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={statusFilter === key}
                  onClick={() => setStatusFilter(key)}
                  className={
                    statusFilter === key
                      ? 'px-2.5 py-1 rounded-full text-[12px] font-medium bg-brand text-white cursor-pointer'
                      : 'px-2.5 py-1 rounded-full text-[12px] bg-surface border border-line text-secondary hover:text-primary cursor-pointer'
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-[230px]">
              <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label={t('searchTasksLabel')}
                placeholder={t('searchTasksPlaceholder')}
                className="pl-8 h-[30px]"
              />
            </div>
          </div>

          {/* Task Table / Mobile Cards */}
          <Card padded={false} className="overflow-hidden">
            {tasksQuery.isLoading ? (
              <div role="status" className="py-12 text-center text-[13px] text-muted">{t('tasksLoading')}</div>
            ) : tasksQuery.isError ? (
              <div role="alert" className="flex flex-col items-center gap-3 py-10 px-4 text-center text-[13px] text-[var(--color-status-danger-text)]">
                <span>{t('tasksLoadError')}{(tasksQuery.error as Error).message}</span>
                <Button size="sm" variant="secondary" onClick={() => void tasksQuery.refetch()}>{t('retry')}</Button>
              </div>
            ) : filteredTasks.length === 0 ? (
              tasks.length === 0 ? (
                <EmptyState
                  title={t('emptyTasksTitle')}
                  description={t('emptyTasksDesc')}
                  action={
                    <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                      + {t('newTransferTask')}
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  title={t('emptyFilteredTasksTitle')}
                  description={t('emptyFilteredTasksDesc')}
                />
              )
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-subtle text-[12px] text-muted">
                        <th className="py-2.5 px-3.5 font-normal">{t('colId')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colSourceContent')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colTargetProfile')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colProgress')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colStatus')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colUpdatedAt')}</th>
                        <th className="py-2.5 px-3.5 font-normal text-right">{t('colActions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTasks.map((task, idx) => {
                        const progress = describeTaskProgress(task, lang);
                        return (
                        <tr
                          key={task.id}
                          className={`border-t border-line-subtle ${idx % 2 === 1 ? 'bg-subtle/40' : ''}`}
                        >
                          <td className="py-2.5 px-3.5 mono text-[12px] text-accent whitespace-nowrap">
                            #{task.id}
                          </td>
                          <td className="py-2.5 px-3 max-w-[260px]">
                            <div className="text-[13px] font-medium text-primary truncate" title={task.source_link}>
                              {task.source_link}
                            </div>
                            {task.display_file_name && (
                              <div className="text-[11px] text-muted truncate">{task.display_file_name}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-[12px] text-secondary whitespace-nowrap">
                            {task.target_profile || 'pikpak'}
                          </td>
                          <td className="py-2.5 px-3 min-w-[130px]">
                            <div className="mono text-[12px] text-secondary">
                              {task.completed_items} / {task.total_items} ({task.progress_percent}%)
                            </div>
                            {progress.summaryText && (
                              <div className="mono text-[11px] text-secondary mt-0.5">
                                {progress.summaryText}
                              </div>
                            )}
                            <ProgressBar percent={progress.barPercent} className="mt-1 h-[4px]" />
                          </td>
                          <td className="py-2.5 px-3">
                            <StatusBadge status={task.status} />
                          </td>
                          <td className="py-2.5 px-3 mono text-[12px] text-muted whitespace-nowrap">
                            {formatTime(task.updated_at)}
                          </td>
                          <td className="py-2.5 px-3.5">
                            <div className="flex items-center justify-end gap-1.5">
                              {task.can_pause && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  aria-label={fmt('pauseTaskAria', { id: task.id })}
                                  onClick={() => actionMutation.mutate({ id: task.id, action: 'pause' })}
                                >
                                  <Pause aria-hidden="true" className="w-3 h-3" />
                                </Button>
                              )}
                              {task.can_resume && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  aria-label={fmt('resumeTaskAria', { id: task.id })}
                                  onClick={() => actionMutation.mutate({ id: task.id, action: 'resume' })}
                                >
                                  <Play aria-hidden="true" className="w-3 h-3" />
                                </Button>
                              )}
                              {task.can_retry && (
                                <Button
                                  size="sm"
                                  variant="primary"
                                  onClick={() => actionMutation.mutate({ id: task.id, action: 'retry-failed' })}
                                >
                                  {t('retry')}
                                </Button>
                              )}
                              <Button size="sm" variant="secondary" onClick={() => setDetailTaskId(task.id)}>
                                {t('detail')}
                              </Button>
                              {task.can_delete && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => deleteMutation.mutate(task.id)}
                                  aria-label={fmt('deleteTaskAria', { id: task.id })}
                                  title={t('deleteTaskTitle')}
                                >
                                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                                </Button>
                              )}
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
                  {filteredTasks.map((task) => {
                    const progress = describeTaskProgress(task, lang);
                    return (
                    <div key={task.id} className="p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="mono text-[12px] text-accent">#{task.id}</span>
                          <span className="text-[13px] font-medium truncate">{task.source_link}</span>
                        </div>
                        <StatusBadge status={task.status} />
                      </div>
                      <div className="flex items-center justify-between text-[12px] text-secondary">
                        <span>{task.target_profile}</span>
                        <span className="mono">
                          {task.completed_items} / {task.total_items} ({task.progress_percent}%)
                        </span>
                      </div>
                      {progress.summaryText && (
                        <div className="mono text-[11px] text-secondary">
                          {progress.summaryText}
                        </div>
                      )}
                      <ProgressBar percent={progress.barPercent} />
                      <div className="flex items-center justify-end gap-2 pt-1">
                        {task.can_pause && (
                          <Button size="sm" variant="secondary" onClick={() => actionMutation.mutate({ id: task.id, action: 'pause' })}>
                            {t('pause')}
                          </Button>
                        )}
                        {task.can_resume && (
                          <Button size="sm" variant="primary" onClick={() => actionMutation.mutate({ id: task.id, action: 'resume' })}>
                            {t('resume')}
                          </Button>
                        )}
                        {task.can_retry && (
                          <Button size="sm" variant="primary" onClick={() => actionMutation.mutate({ id: task.id, action: 'retry-failed' })}>
                            {t('retry')}
                          </Button>
                        )}
                        <Button size="sm" variant="secondary" onClick={() => setDetailTaskId(task.id)}>
                          {t('detail')}
                        </Button>
                        {task.can_delete && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => deleteMutation.mutate(task.id)}
                            aria-label={fmt('deleteTaskAria', { id: task.id })}
                            title={t('deleteTaskTitle')}
                          >
                            <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                    );
                  })}
                </div>
              </>
            )}
          </Card>
        </>
      )}

      {tab === 'watch-fallback' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', fmt('transfersFilterAll', { count: watchFallbackCounts?.total ?? watchFallbackTasks.length })],
                  ['running', fmt('transfersFilterRunning', { count: watchFallbackCounts?.active ?? 0 })],
                  ['paused', fmt('transfersFilterPaused', { count: watchFallbackCounts?.paused ?? 0 })],
                  ['failed', fmt('transfersFilterFailed', { count: watchFallbackCounts?.failed ?? 0 })],
                  ['completed', fmt('transfersFilterCompleted', { count: watchFallbackCounts?.completed ?? 0 })],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={statusFilter === key}
                  onClick={() => setStatusFilter(key)}
                  className={
                    statusFilter === key
                      ? 'px-2.5 py-1 rounded-full text-[12px] font-medium bg-brand text-white cursor-pointer'
                      : 'px-2.5 py-1 rounded-full text-[12px] bg-surface border border-line text-secondary hover:text-primary cursor-pointer'
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-[230px]">
              <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label={t('searchTasksLabel')}
                placeholder={t('searchTasksPlaceholder')}
                className="pl-8 h-[30px]"
              />
            </div>
          </div>

          <Card padded={false} className="overflow-hidden">
            {watchInlineQuery.isLoading ? (
              <div role="status" className="py-12 text-center text-[13px] text-muted">{t('tasksLoading')}</div>
            ) : watchInlineQuery.isError ? (
              <div role="alert" className="flex flex-col items-center gap-3 py-10 px-4 text-center text-[13px] text-[var(--color-status-danger-text)]">
                <span>{t('tasksLoadError')}{(watchInlineQuery.error as Error).message}</span>
                <Button size="sm" variant="secondary" onClick={() => void watchInlineQuery.refetch()}>{t('retry')}</Button>
              </div>
            ) : filteredWatchFallbackTasks.length === 0 ? (
              watchFallbackTasks.length === 0 ? (
                <EmptyState
                  title={t('emptyWatchFallbackTitle')}
                  description={t('emptyWatchFallbackDesc')}
                />
              ) : (
                <EmptyState
                  title={t('emptyFilteredTasksTitle')}
                  description={t('emptyFilteredTasksDesc')}
                />
              )
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-subtle text-[12px] text-muted">
                        <th className="py-2.5 px-3.5 font-normal">{t('colId')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colSourceContent')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colTargetProfile')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colProgress')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colStatus')}</th>
                        <th className="py-2.5 px-3 font-normal">{t('colUpdatedAt')}</th>
                        <th className="py-2.5 px-3.5 font-normal text-right">{t('colActions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredWatchFallbackTasks.map((task, idx) => {
                        const progress = describeTaskProgress(task, lang);
                        return (
                          <tr
                            key={task.id}
                            className={`border-t border-line-subtle ${idx % 2 === 1 ? 'bg-subtle/40' : ''}`}
                          >
                            <td className="py-2.5 px-3.5 mono text-[12px] text-accent whitespace-nowrap">
                              #{task.id}
                            </td>
                            <td className="py-2.5 px-3 max-w-[260px]">
                              <div className="text-[13px] font-medium text-primary truncate" title={task.display_file_name || task.source_link}>
                                {task.display_file_name || task.source_link}
                              </div>
                              <div className="text-[11px] text-muted truncate" title={task.source_link}>
                                {task.source_link}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-[12px] text-secondary whitespace-nowrap">
                              {task.target_profile || 'pikpak'}
                            </td>
                            <td className="py-2.5 px-3 min-w-[170px]">
                              <div className="mono text-[12px] text-secondary">
                                {progress.summaryText || `${task.completed_items} / ${task.total_items} (${task.progress_percent}%)`}
                              </div>
                              <ProgressBar percent={progress.barPercent} className="mt-1 h-[4px]" />
                            </td>
                            <td className="py-2.5 px-3">
                              <StatusBadge status={task.status} />
                            </td>
                            <td className="py-2.5 px-3 mono text-[12px] text-muted whitespace-nowrap">
                              {formatTime(task.updated_at)}
                            </td>
                            <td className="py-2.5 px-3.5">
                              <div className="flex items-center justify-end gap-1.5">
                                {task.can_retry && (
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    onClick={() => actionMutation.mutate({ id: task.id, action: 'retry-failed' })}
                                  >
                                    {t('retry')}
                                  </Button>
                                )}
                                <Button size="sm" variant="secondary" onClick={() => setDetailTaskId(task.id)}>
                                  {t('detail')}
                                </Button>
                                {task.can_delete && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => deleteMutation.mutate(task.id)}
                                    aria-label={fmt('deleteTaskAria', { id: task.id })}
                                    title={t('deleteTaskTitle')}
                                  >
                                    <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                                  </Button>
                                )}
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
                  {filteredWatchFallbackTasks.map((task) => {
                    const progress = describeTaskProgress(task, lang);
                    return (
                      <div key={task.id} className="p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="mono text-[12px] text-accent">#{task.id}</span>
                            <span className="text-[13px] font-medium truncate">{task.display_file_name || task.source_link}</span>
                          </div>
                          <StatusBadge status={task.status} />
                        </div>
                        <div className="flex items-center justify-between text-[12px] text-secondary">
                          <span>{task.target_profile || 'pikpak'}</span>
                          <span className="mono">
                            {progress.summaryText || `${task.completed_items} / ${task.total_items} (${task.progress_percent}%)`}
                          </span>
                        </div>
                        <ProgressBar percent={progress.barPercent} />
                        <div className="flex items-center justify-end gap-2 pt-1">
                          {task.can_retry && (
                            <Button size="sm" variant="primary" onClick={() => actionMutation.mutate({ id: task.id, action: 'retry-failed' })}>
                              {t('retry')}
                            </Button>
                          )}
                          <Button size="sm" variant="secondary" onClick={() => setDetailTaskId(task.id)}>
                            {t('detail')}
                          </Button>
                          {task.can_delete && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => deleteMutation.mutate(task.id)}
                              aria-label={fmt('deleteTaskAria', { id: task.id })}
                              title={t('deleteTaskTitle')}
                            >
                              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </Card>
        </>
      )}

      {tab === 'channel-download' && (
        <Card className="max-w-2xl space-y-4">
          <h2 className="text-[15px] font-semibold flex items-center gap-2">
            <Download className="w-4 h-4 text-accent" />
            {t('channelDownloadTitle')}
          </h2>
          <div className="space-y-1.5">
            <label htmlFor="transfer-dl-links" className="text-[12px] text-secondary">{t('channelLinksLabel')}</label>
            <Textarea
              id="transfer-dl-links"
              rows={4}
              value={dlLinks}
              onChange={(e) => setDlLinks(e.target.value)}
              placeholder="https://t.me/example_channel"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="transfer-dl-start" className="text-[12px] text-secondary">{t('dlStartLabel')}</label>
              <Input id="transfer-dl-start" value={dlStartTime} onChange={(e) => setDlStartTime(e.target.value)} placeholder="YYYY-MM-DD" />
            </div>
            <div className="space-y-1">
              <label htmlFor="transfer-dl-end" className="text-[12px] text-secondary">{t('dlEndLabel')}</label>
              <Input id="transfer-dl-end" value={dlEndTime} onChange={(e) => setDlEndTime(e.target.value)} placeholder="YYYY-MM-DD" />
            </div>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="transfer-dl-keywords" className="text-[12px] text-secondary">{t('dlKeywordsLabel')}</label>
            <Input id="transfer-dl-keywords" value={dlKeywords} onChange={(e) => setDlKeywords(e.target.value)} placeholder={t('dlKeywordsPlaceholder')} />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px]">{t('includeCommentAria')}</span>
            <Toggle checked={dlComment} onChange={setDlComment} label={t('includeCommentAria')} />
          </div>
          <div className="flex justify-end">
            <Button
              variant="primary"
              disabled={channelDlMutation.isPending}
              onClick={() => {
                const links = dlLinks.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
                if (!links.length) {
                  notify(t('notifyDlLinksRequired'), 'warning');
                  return;
                }
                const dateRange =
                  dlStartTime.trim() || dlEndTime.trim()
                    ? {
                        enabled: true,
                        start_date: dlStartTime.trim() || undefined,
                        end_date: dlEndTime.trim() || undefined,
                      }
                    : { enabled: false };
                channelDlMutation.mutate({
                  links,
                  keywords: dlKeywords
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                  include_comment: dlComment,
                  date_range: dateRange,
                });
              }}
            >
              {t('createDownloadTask')}
            </Button>
          </div>
        </Card>
      )}

      {tab === 'upload' && (
        <Card className="max-w-2xl space-y-4">
          <h2 className="text-[15px] font-semibold flex items-center gap-2">
            <Upload className="w-4 h-4 text-accent" />
            {t('uploadTitle')}
          </h2>
          <div className="space-y-1.5">
            <label htmlFor="transfer-up-path" className="text-[12px] text-secondary">{t('upLocalPathLabel')}</label>
            <Input
              id="transfer-up-path"
              value={upLocalPath}
              onChange={(e) => setUpLocalPath(e.target.value)}
              placeholder={t('upLocalPathPlaceholder')}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="transfer-up-target" className="text-[12px] text-secondary">{t('upTargetLinkLabel')}</label>
            <Input
              id="transfer-up-target"
              value={upTargetLink}
              onChange={(e) => setUpTargetLink(e.target.value)}
              placeholder="https://t.me/your_channel"
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px]">{t('upRecursiveLabel')}</span>
            <Toggle checked={upRecursive} onChange={setUpRecursive} label={t('upRecursiveLabel')} />
          </div>
          <div className="flex justify-end">
            <Button
              variant="primary"
              disabled={uploadMutation.isPending}
              onClick={() => {
                if (!upLocalPath.trim() || !upTargetLink.trim()) {
                  notify(t('notifyUploadRequired'), 'warning');
                  return;
                }
                uploadMutation.mutate({
                  path: upLocalPath.trim(),
                  target_link: upTargetLink.trim(),
                  recursive: upRecursive,
                });
              }}
            >
              {t('createUploadTask')}
            </Button>
          </div>
        </Card>
      )}

      {tab === 'operations' && (
        <Card padded={false} className="overflow-hidden">
          <div className="px-4 py-3 border-b border-line flex items-center justify-between">
            <span className="text-[13px] font-semibold flex items-center gap-2">
              <History className="w-4 h-4 text-accent" />
              {t('recentOperations')}
            </span>
            <Button size="sm" variant="secondary" onClick={() => void opsQuery.refetch()}>
              {t('refresh')}
            </Button>
          </div>
          {opsQuery.isLoading ? (
            <div role="status" className="py-12 text-center text-[13px] text-muted">{t('loading')}</div>
          ) : opsQuery.isError ? (
            <div role="alert" className="flex flex-col items-center gap-3 py-10 px-4 text-center text-[13px] text-[var(--color-status-danger-text)]">
              <span>{t('operationsLoadError')}{(opsQuery.error as Error).message}</span>
              <Button size="sm" variant="secondary" onClick={() => void opsQuery.refetch()}>{t('retry')}</Button>
            </div>
          ) : (opsQuery.data?.operations ?? []).length === 0 ? (
            <EmptyState title={t('emptyOperations')} />
          ) : (
            <div className="divide-y divide-line-subtle">
              {(opsQuery.data?.operations ?? []).map((op, i) => {
                const target = operationTarget(op);
                return (
                  <div key={op.id || i} className="px-4 py-3 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-medium">
                          {OPERATION_TYPE_LABEL_KEYS[op.type] ? t(OPERATION_TYPE_LABEL_KEYS[op.type]) : op.type || t('operationFallback')}
                        </span>
                        <StatusBadge status={op.status} />
                      </div>
                      {target && (
                        <div className="text-[12px] text-secondary mt-0.5 break-words">{target}</div>
                      )}
                      {op.error_message && (
                        <div
                          className="text-[12px] mt-0.5 break-words"
                          style={{ color: 'var(--color-status-danger-text)' }}
                        >
                          {op.error_message}
                        </div>
                      )}
                    </div>
                    <span className="mono text-[11px] text-muted shrink-0">{formatTime(op.created_at)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* Create Transfer Drawer */}
      <Drawer
        open={createOpen}
        title={t('createTransferTitle')}
        subtitle={t('createTransferSubtitle')}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={createMutation.isPending}
              onClick={handleSubmitCreate}
            >
              {createMutation.isPending ? t('creating') : t('createTask')}
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <label htmlFor="transfer-source-link" className="text-[12px] text-secondary">{t('sourceLinkLabel')}</label>
          <Input
            id="transfer-source-link"
            value={sourceLink}
            onChange={(e) => setSourceLink(e.target.value)}
            placeholder="https://t.me/channel/123"
          />
          <div className="text-[11px] text-muted">
            {t('sourceLinkHint')}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label htmlFor="transfer-start-id" className="text-[12px] text-secondary">{t('startIdLabel')}</label>
            <Input
              id="transfer-start-id"
              value={startId}
              onChange={(e) => {
                setStartId(e.target.value);
                if (rangeErrors.start) setRangeErrors((prev) => ({ ...prev, start: undefined }));
              }}
              placeholder={t('startIdPlaceholder')}
              className="mono"
              aria-invalid={Boolean(rangeErrors.start)}
              aria-describedby={rangeErrors.start ? 'transfer-start-error' : undefined}
            />
            {rangeErrors.start && (
              <p id="transfer-start-error" role="alert" className="text-[12px]" style={{ color: 'var(--color-status-danger-text)' }}>
                {rangeErrors.start}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <label htmlFor="transfer-end-id" className="text-[12px] text-secondary">{t('endIdLabel')}</label>
            <Input
              id="transfer-end-id"
              value={endId}
              onChange={(e) => {
                setEndId(e.target.value);
                if (rangeErrors.end) setRangeErrors((prev) => ({ ...prev, end: undefined }));
              }}
              placeholder={t('endIdPlaceholder')}
              className="mono"
              aria-invalid={Boolean(rangeErrors.end)}
              aria-describedby={rangeErrors.end ? 'transfer-end-error' : undefined}
            />
            {rangeErrors.end && (
              <p id="transfer-end-error" role="alert" className="text-[12px]" style={{ color: 'var(--color-status-danger-text)' }}>
                {rangeErrors.end}
              </p>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="transfer-topic-ids" className="text-[12px] text-secondary">{t('topicIdsLabel')}</label>
          <Input
            id="transfer-topic-ids"
            value={topicIds}
            onChange={(e) => {
              setTopicIds(e.target.value);
              if (topicIdsError) setTopicIdsError('');
            }}
            placeholder={t('topicIdsPlaceholder')}
            className="mono"
            aria-invalid={Boolean(topicIdsError)}
            aria-describedby={topicIdsError ? 'transfer-topic-ids-error' : 'transfer-topic-ids-hint'}
          />
          {topicIdsError ? (
            <p id="transfer-topic-ids-error" role="alert" className="text-[12px]" style={{ color: 'var(--color-status-danger-text)' }}>
              {topicIdsError}
            </p>
          ) : (
            <div id="transfer-topic-ids-hint" className="text-[11px] text-muted">
              {t('topicIdsHint')}
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <label htmlFor="transfer-target-profile" className="text-[12px] text-secondary">{t('colTargetProfile')}</label>
          <Select id="transfer-target-profile" value={targetProfile} onChange={(e) => setTargetProfile(e.target.value)}>
            <option value="pikpak">{t('profilePikpakOption')}</option>
            <option value="telegram">{t('profileTelegramOption')}</option>
          </Select>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="transfer-target-link" className="text-[12px] text-secondary">{t('targetLinkLabel')}</label>
          <Input id="transfer-target-link" value={targetLink} onChange={(e) => setTargetLink(e.target.value)} />
        </div>

        <div className="rounded-[8px] border border-line p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px]">{t('includeCommentLabel')}</span>
            <Toggle checked={includeComment} onChange={setIncludeComment} label={t('includeCommentAria')} />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px]">{t('resolveDeepLinkLabel')}</span>
            <Toggle checked={resolveDeepLink} onChange={setResolveDeepLink} label={t('resolveDeepLinkAria')} />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px]">{t('archiveByAuthorLabel')}</span>
            <Toggle checked={archiveByAuthor} onChange={setArchiveByAuthor} label={t('archiveByAuthorAria')} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="transfer-archive-title-source" className="text-[12px] text-secondary">
              {t('archiveTitleSourceLabel')}
            </label>
            <Select
              id="transfer-archive-title-source"
              value={archiveTitleSource}
              onChange={(e) => setArchiveTitleSource(e.target.value)}
            >
              <option value="auto">{t('archiveTitleAuto')}</option>
              <option value="title">{t('archiveTitleTitle')}</option>
              <option value="hashtag">{t('archiveTitleHashtag')}</option>
              <option value="body">{t('archiveTitleBody')}</option>
            </Select>
            <div className="text-[11px] text-muted">
              {t('archiveTitleHint')}
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-[12px] text-secondary mb-1.5">{t('mediaTypesLegend')}</legend>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="transfer-media-types-mode"
                  value="inherit"
                  checked={mediaTypesMode === 'inherit'}
                  onChange={() => setMediaTypesMode('inherit')}
                  className="h-4 w-4 accent-[var(--color-brand-primary)] cursor-pointer"
                />
                <span>{t('mediaTypesInherit')}</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="transfer-media-types-mode"
                  value="custom"
                  checked={mediaTypesMode === 'custom'}
                  onChange={() => setMediaTypesMode('custom')}
                  className="h-4 w-4 accent-[var(--color-brand-primary)] cursor-pointer"
                />
                <span>{t('mediaTypesCustom')}</span>
              </label>
            </div>
            <div className="text-[11px] text-muted">
              {t('mediaTypesHint')}
            </div>
            {mediaTypesMode === 'custom' && (
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 pt-1 sm:grid-cols-4">
                {MEDIA_TYPE_OPTIONS.map((option) => (
                  <label key={option.key} className="inline-flex items-center gap-2 text-[13px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mediaTypeSelection[option.key]}
                      onChange={(e) =>
                        setMediaTypeSelection((prev) => ({
                          ...prev,
                          [option.key]: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 accent-[var(--color-brand-primary)] cursor-pointer"
                    />
                    <span>{t(option.labelKey)}</span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        </div>
      </Drawer>

      {/* Task Detail Drawer */}
      <Drawer
        open={detailTaskId !== null}
        title={detail ? fmt('taskDetailTitle', { id: detail.task.id }) : fmt('taskDetailTitle', { id: detailTaskId ?? '' })}
        subtitle={detail?.task.source_link}
        onClose={() => setDetailTaskId(null)}
        widthClass="max-w-[540px]"
        footer={
          detail ? (
            <div className="flex gap-2 w-full justify-end">
              {detail.task.can_pause && (
                <Button variant="secondary" onClick={() => actionMutation.mutate({ id: detail.task.id, action: 'pause' })}>
                  {t('pause')}
                </Button>
              )}
              {detail.task.can_resume && (
                <Button variant="primary" onClick={() => actionMutation.mutate({ id: detail.task.id, action: 'resume' })}>
                  {t('resume')}
                </Button>
              )}
              {detail.task.can_retry && (
                <Button variant="primary" onClick={() => actionMutation.mutate({ id: detail.task.id, action: 'retry-failed' })}>
                  {t('retryFailedItems')}
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {detailQuery.isLoading ? (
          <div role="status" className="text-center py-8 text-muted">{t('loading')}</div>
        ) : detailQuery.isError ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-8 text-center text-[13px] text-[var(--color-status-danger-text)]">
            <span>{t('taskDetailLoadError')}{(detailQuery.error as Error).message}</span>
            <Button size="sm" variant="secondary" onClick={() => void detailQuery.refetch()}>{t('retry')}</Button>
          </div>
        ) : !detail ? (
          <div className="text-center py-8 text-muted">{t('empty')}</div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2.5 text-[12px]">
              <div className="rounded-[8px] bg-subtle p-2.5">
                <div className="text-muted">{t('colStatus')}</div>
                <div className="mt-1">
                  <StatusBadge status={detail.task.status} />
                </div>
              </div>
              <div className="rounded-[8px] bg-subtle p-2.5">
                <div className="text-muted">{t('totalProgress')}</div>
                <div className="mono text-[15px] font-semibold mt-1">
                  {detail.task.completed_items} / {detail.task.total_items} ({detail.task.progress_percent}%)
                </div>
                {detailProgress?.summaryText && (
                  <div className="mono text-[11px] text-secondary mt-1">
                    {detailProgress.summaryText}
                  </div>
                )}
              </div>
            </div>
            {detail.task.error_message && (
              <div
                className="rounded-[8px] p-2.5 text-[12px]"
                style={{
                  backgroundColor: 'var(--color-status-danger-bg)',
                  color: 'var(--color-status-danger-text)',
                }}
              >
                {detail.task.error_message}
              </div>
            )}

            <div>
              <div className="text-[13px] font-semibold mb-2">
                {fmt('transferItemsTitle', { count: detail.items?.length ?? 0 })}
              </div>
              <div className="space-y-1.5">
                {(detail.items ?? []).slice(0, 60).map((item) => {
                  const itemProgress = describeItemProgress(item, lang);
                  return (
                    <div key={item.id} className="rounded-[8px] border border-line px-3 py-2 text-[12px] space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-primary truncate">{item.file_name || `Item #${item.id}`}</span>
                        <StatusBadge status={item.status} />
                      </div>
                      <div className="flex items-center justify-between text-muted mono text-[11px]">
                        <span>{formatBytes(item.file_size)}</span>
                        <span>{item.media_type || item.phase || ''}</span>
                      </div>
                      {itemProgress.isActive && (itemProgress.hasByteProgress || itemProgress.summaryText) && (
                        <div className="space-y-1 pt-1">
                          <ProgressBar percent={itemProgress.barPercent} className="h-[4px]" />
                          {itemProgress.summaryText && (
                            <div className="mono text-[11px] text-secondary">
                              {itemProgress.summaryText}
                            </div>
                          )}
                        </div>
                      )}
                      {item.error_message && (
                        <div style={{ color: 'var(--color-status-danger-text)' }}>{item.error_message}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="text-[13px] font-semibold mb-2">
                {fmt('recentEventsTitle', { count: detail.events?.length ?? 0 })}
              </div>
              <div className="space-y-1">
                {(detail.events ?? []).slice(0, 30).map((ev) => (
                  <div key={ev.id} className="text-[12px] flex items-start gap-2 py-1 border-b border-line-subtle last:border-0">
                    <span className="mono text-[11px] text-muted shrink-0">{formatTime(ev.created_at)}</span>
                    <span className="text-secondary break-words">{ev.message}</span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </Drawer>
    </div>
  );
}

export type { TaskModel };
