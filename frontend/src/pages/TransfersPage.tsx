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
import type { TasksResponse, TaskModel, TaskDetailResponse } from '../api/types';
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
import { useI18n } from '../contexts/I18nContext';

type TransferSubTab = 'tasks' | 'channel-download' | 'upload' | 'operations';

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
  { key: 'video', label: '视频' },
  { key: 'photo', label: '图片' },
  { key: 'audio', label: '音频' },
  { key: 'document', label: '文件' },
  { key: 'voice', label: '语音' },
  { key: 'text', label: '文本' },
  { key: 'animation', label: '动图' },
  { key: 'video_note', label: '圆形视频' },
] as const;

type MediaTypeKey = (typeof MEDIA_TYPE_OPTIONS)[number]['key'];
type MediaTypeSelection = Record<MediaTypeKey, boolean>;

const ALL_MEDIA_TYPES: MediaTypeSelection = {
  video: true,
  photo: true,
  audio: true,
  document: true,
  voice: true,
  text: true,
  animation: true,
  video_note: true,
};

const OPERATION_TYPE_LABELS: Record<string, string> = {
  channel_download: '频道下载',
  upload: '本地上传',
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

function validateMessageRange(startRaw: string, endRaw: string): RangeErrors {
  const start = startRaw.trim();
  const end = endRaw.trim();
  if (!start && !end) return {};
  if (!start || !end) {
    return {
      ...(start ? {} : { start: '起始消息 ID 必须与结束消息 ID 同时填写' }),
      ...(end ? {} : { end: '结束消息 ID 必须与起始消息 ID 同时填写' }),
    };
  }
  const errors: RangeErrors = {};
  if (!/^\d+$/.test(start) || Number(start) <= 0) {
    errors.start = '起始消息 ID 必须是正整数';
  }
  if (!/^\d+$/.test(end) || Number(end) <= 0) {
    errors.end = '结束消息 ID 必须是正整数';
  }
  if (!errors.start && !errors.end && Number(end) < Number(start)) {
    errors.end = '结束消息 ID 不能小于起始消息 ID';
  }
  return errors;
}

export function TransfersPage({ initialTab = 'tasks' }: { initialTab?: TransferSubTab }) {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { t } = useI18n();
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
      notify(`转存任务 #${res.task_id} 已创建`, 'success');
      setCreateOpen(false);
      setSourceLink('');
      setStartId('');
      setEndId('');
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
      notify(`任务 #${vars.id} 操作已提交（${vars.action}）`, 'success');
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
      void queryClient.invalidateQueries({ queryKey: ['task-detail', vars.id] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.delete(`/api/tasks/${id}`),
    onSuccess: (_d, id) => {
      notify(`任务 #${id} 已删除`, 'success');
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
      notify(`已提交 ${res.created} 个频道下载任务`, 'success');
      setDlLinks('');
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const uploadMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post('/api/uploads', body),
    onSuccess: () => {
      notify('本地上传任务已提交', 'success');
      setUpLocalPath('');
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const tasks = tasksQuery.data?.tasks ?? [];
  const taskStats = tasksQuery.data?.task_stats;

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

  function handleSubmitCreate() {
    const errors = validateMessageRange(startId, endId);
    setRangeErrors(errors);
    if (errors.start || errors.end) return;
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
      start_id: start ? Number(start) : null,
      end_id: end ? Number(end) : null,
    };
    createMutation.mutate(payload);
  }

  const detail = detailQuery.data;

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
                  ['all', `全部 ${taskStats?.total_tasks ?? tasks.length}`],
                  ['running', `运行/排队 ${(taskStats?.running_tasks ?? 0) + (taskStats?.pending_tasks ?? 0)}`],
                  ['paused', `已暂停 ${taskStats?.paused_tasks ?? 0}`],
                  ['failed', `异常 ${taskStats?.failed_tasks ?? 0}`],
                  ['completed', `已完成 ${taskStats?.completed_tasks ?? 0}`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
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
                placeholder="搜索任务 ID / 链接 / 文件名..."
                className="pl-8 h-[30px]"
              />
            </div>
          </div>

          {/* Task Table / Mobile Cards */}
          <Card padded={false} className="overflow-hidden">
            {filteredTasks.length === 0 ? (
              <EmptyState
                title="还没有转存任务"
                description="点击右上角「新建转存任务」创建第一个任务。"
                action={
                  <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                    + 新建转存任务
                  </Button>
                }
              />
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-subtle text-[12px] text-muted">
                        <th className="py-2.5 px-3.5 font-normal">ID</th>
                        <th className="py-2.5 px-3 font-normal">来源链接 / 内容</th>
                        <th className="py-2.5 px-3 font-normal">目标配置</th>
                        <th className="py-2.5 px-3 font-normal">进度</th>
                        <th className="py-2.5 px-3 font-normal">状态</th>
                        <th className="py-2.5 px-3 font-normal">更新时间</th>
                        <th className="py-2.5 px-3.5 font-normal text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTasks.map((task, idx) => (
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
                            <ProgressBar percent={task.progress_percent} className="mt-1 h-[4px]" />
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
                                  onClick={() => actionMutation.mutate({ id: task.id, action: 'pause' })}
                                >
                                  <Pause className="w-3 h-3" />
                                </Button>
                              )}
                              {task.can_resume && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => actionMutation.mutate({ id: task.id, action: 'resume' })}
                                >
                                  <Play className="w-3 h-3" />
                                </Button>
                              )}
                              {task.can_retry && (
                                <Button
                                  size="sm"
                                  variant="primary"
                                  onClick={() => actionMutation.mutate({ id: task.id, action: 'retry-failed' })}
                                >
                                  重试
                                </Button>
                              )}
                              <Button size="sm" variant="secondary" onClick={() => setDetailTaskId(task.id)}>
                                详情
                              </Button>
                              {task.can_delete && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => deleteMutation.mutate(task.id)}
                                  aria-label={`删除任务 #${task.id}`}
                                  title="删除任务"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="md:hidden divide-y divide-line-subtle">
                  {filteredTasks.map((task) => (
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
                      <ProgressBar percent={task.progress_percent} />
                      <div className="flex items-center justify-end gap-2 pt-1">
                        {task.can_pause && (
                          <Button size="sm" variant="secondary" onClick={() => actionMutation.mutate({ id: task.id, action: 'pause' })}>
                            暂停
                          </Button>
                        )}
                        {task.can_resume && (
                          <Button size="sm" variant="primary" onClick={() => actionMutation.mutate({ id: task.id, action: 'resume' })}>
                            恢复
                          </Button>
                        )}
                        {task.can_retry && (
                          <Button size="sm" variant="primary" onClick={() => actionMutation.mutate({ id: task.id, action: 'retry-failed' })}>
                            重试
                          </Button>
                        )}
                        <Button size="sm" variant="secondary" onClick={() => setDetailTaskId(task.id)}>
                          详情
                        </Button>
                        {task.can_delete && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => deleteMutation.mutate(task.id)}
                            aria-label={`删除任务 #${task.id}`}
                            title="删除任务"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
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
            创建频道下载任务
          </h2>
          <div className="space-y-1.5">
            <label className="text-[12px] text-secondary">频道链接（每行一个）</label>
            <Textarea
              rows={4}
              value={dlLinks}
              onChange={(e) => setDlLinks(e.target.value)}
              placeholder="https://t.me/example_channel"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[12px] text-secondary">起始时间（可选）</label>
              <Input value={dlStartTime} onChange={(e) => setDlStartTime(e.target.value)} placeholder="YYYY-MM-DD" />
            </div>
            <div className="space-y-1">
              <label className="text-[12px] text-secondary">结束时间（可选）</label>
              <Input value={dlEndTime} onChange={(e) => setDlEndTime(e.target.value)} placeholder="YYYY-MM-DD" />
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-[12px] text-secondary">关键词过滤（可选，逗号分隔）</label>
            <Input value={dlKeywords} onChange={(e) => setDlKeywords(e.target.value)} placeholder="留空不过滤" />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px]">包含评论区</span>
            <Toggle checked={dlComment} onChange={setDlComment} label="包含评论区" />
          </div>
          <div className="flex justify-end">
            <Button
              variant="primary"
              disabled={channelDlMutation.isPending}
              onClick={() => {
                const links = dlLinks.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
                if (!links.length) {
                  notify('请输入至少一条频道链接', 'warning');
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
              创建下载任务
            </Button>
          </div>
        </Card>
      )}

      {tab === 'upload' && (
        <Card className="max-w-2xl space-y-4">
          <h2 className="text-[15px] font-semibold flex items-center gap-2">
            <Upload className="w-4 h-4 text-accent" />
            本地上传任务
          </h2>
          <div className="space-y-1.5">
            <label className="text-[12px] text-secondary">本地目录或文件路径</label>
            <Input
              value={upLocalPath}
              onChange={(e) => setUpLocalPath(e.target.value)}
              placeholder="/app/downloads 或具体文件路径"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-[12px] text-secondary">目标频道链接</label>
            <Input
              value={upTargetLink}
              onChange={(e) => setUpTargetLink(e.target.value)}
              placeholder="https://t.me/your_channel"
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px]">递归上传子目录</span>
            <Toggle checked={upRecursive} onChange={setUpRecursive} label="递归上传子目录" />
          </div>
          <div className="flex justify-end">
            <Button
              variant="primary"
              disabled={uploadMutation.isPending}
              onClick={() => {
                if (!upLocalPath.trim() || !upTargetLink.trim()) {
                  notify('请填写本地路径与目标频道', 'warning');
                  return;
                }
                uploadMutation.mutate({
                  path: upLocalPath.trim(),
                  target_link: upTargetLink.trim(),
                  recursive: upRecursive,
                });
              }}
            >
              创建上传任务
            </Button>
          </div>
        </Card>
      )}

      {tab === 'operations' && (
        <Card padded={false} className="overflow-hidden">
          <div className="px-4 py-3 border-b border-line flex items-center justify-between">
            <span className="text-[13px] font-semibold flex items-center gap-2">
              <History className="w-4 h-4 text-accent" />
              最近操作历史
            </span>
            <Button size="sm" variant="secondary" onClick={() => void opsQuery.refetch()}>
              刷新
            </Button>
          </div>
          {(opsQuery.data?.operations ?? []).length === 0 ? (
            <EmptyState title="暂无操作记录" />
          ) : (
            <div className="divide-y divide-line-subtle">
              {(opsQuery.data?.operations ?? []).map((op, i) => {
                const target = operationTarget(op);
                return (
                  <div key={op.id || i} className="px-4 py-3 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-medium">
                          {OPERATION_TYPE_LABELS[op.type] || op.type || '操作'}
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
        title="新建转存任务"
        subtitle="支持消息/频道/私有合集链接，按需开启深链取片与评论区抓取"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={createMutation.isPending}
              onClick={handleSubmitCreate}
            >
              {createMutation.isPending ? '创建中…' : '创建任务'}
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <label htmlFor="transfer-source-link" className="text-[12px] text-secondary">来源链接</label>
          <Input
            id="transfer-source-link"
            value={sourceLink}
            onChange={(e) => setSourceLink(e.target.value)}
            placeholder="https://t.me/channel/123"
          />
          <div className="text-[11px] text-muted">
            频道根链接留空起止消息 ID 时，服务端会在创建任务时自动检测消息范围。
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label htmlFor="transfer-start-id" className="text-[12px] text-secondary">起始消息 ID（可选）</label>
            <Input
              id="transfer-start-id"
              value={startId}
              onChange={(e) => {
                setStartId(e.target.value);
                if (rangeErrors.start) setRangeErrors((prev) => ({ ...prev, start: undefined }));
              }}
              placeholder="留空自动检测"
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
            <label htmlFor="transfer-end-id" className="text-[12px] text-secondary">结束消息 ID（可选）</label>
            <Input
              id="transfer-end-id"
              value={endId}
              onChange={(e) => {
                setEndId(e.target.value);
                if (rangeErrors.end) setRangeErrors((prev) => ({ ...prev, end: undefined }));
              }}
              placeholder="与起始 ID 配对"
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
          <label htmlFor="transfer-target-profile" className="text-[12px] text-secondary">目标配置</label>
          <Select id="transfer-target-profile" value={targetProfile} onChange={(e) => setTargetProfile(e.target.value)}>
            <option value="pikpak">PikPak 文档转存（按来源频道归档）</option>
            <option value="telegram">通用 Telegram 目标</option>
          </Select>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="transfer-target-link" className="text-[12px] text-secondary">目标链接</label>
          <Input id="transfer-target-link" value={targetLink} onChange={(e) => setTargetLink(e.target.value)} />
        </div>

        <div className="rounded-[8px] border border-line p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px]">包含评论区（延迟抓取回复）</span>
            <Toggle checked={includeComment} onChange={setIncludeComment} label="包含评论区" />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px]">深链取片（StartBot 解析）</span>
            <Toggle checked={resolveDeepLink} onChange={setResolveDeepLink} label="深链取片" />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px]">按作者归档（Archive Author）</span>
            <Toggle checked={archiveByAuthor} onChange={setArchiveByAuthor} label="按作者归档" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="transfer-archive-title-source" className="text-[12px] text-secondary">
              归档标题来源
            </label>
            <Select
              id="transfer-archive-title-source"
              value={archiveTitleSource}
              onChange={(e) => setArchiveTitleSource(e.target.value)}
            >
              <option value="auto">自动</option>
              <option value="title">优先标题</option>
              <option value="hashtag">优先标签</option>
              <option value="body">优先正文</option>
            </Select>
            <div className="text-[11px] text-muted">
              控制叶子目录摘要优先取标题、标签或正文；与按作者归档无关，默认自动。
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-[12px] text-secondary mb-1.5">媒体类型</legend>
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
                <span>使用系统设置</span>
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
                <span>自定义</span>
              </label>
            </div>
            <div className="text-[11px] text-muted">
              自定义时整表替换系统设置；默认继承全局允许的媒体类型。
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
                    <span>{option.label}</span>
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
        title={detail ? `任务详情 #${detail.task.id}` : `任务详情 #${detailTaskId ?? ''}`}
        subtitle={detail?.task.source_link}
        onClose={() => setDetailTaskId(null)}
        widthClass="max-w-[540px]"
        footer={
          detail ? (
            <div className="flex gap-2 w-full justify-end">
              {detail.task.can_pause && (
                <Button variant="secondary" onClick={() => actionMutation.mutate({ id: detail.task.id, action: 'pause' })}>
                  暂停
                </Button>
              )}
              {detail.task.can_resume && (
                <Button variant="primary" onClick={() => actionMutation.mutate({ id: detail.task.id, action: 'resume' })}>
                  恢复
                </Button>
              )}
              {detail.task.can_retry && (
                <Button variant="primary" onClick={() => actionMutation.mutate({ id: detail.task.id, action: 'retry-failed' })}>
                  重试失败项
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {detailQuery.isLoading || !detail ? (
          <div className="text-center py-8 text-muted">加载中…</div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2.5 text-[12px]">
              <div className="rounded-[8px] bg-subtle p-2.5">
                <div className="text-muted">状态</div>
                <div className="mt-1">
                  <StatusBadge status={detail.task.status} />
                </div>
              </div>
              <div className="rounded-[8px] bg-subtle p-2.5">
                <div className="text-muted">总进度</div>
                <div className="mono text-[15px] font-semibold mt-1">
                  {detail.task.completed_items} / {detail.task.total_items} ({detail.task.progress_percent}%)
                </div>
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
                转存项列表 ({detail.items?.length ?? 0})
              </div>
              <div className="space-y-1.5">
                {(detail.items ?? []).slice(0, 60).map((item) => (
                  <div key={item.id} className="rounded-[8px] border border-line px-3 py-2 text-[12px] space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-primary truncate">{item.file_name || `Item #${item.id}`}</span>
                      <StatusBadge status={item.status} />
                    </div>
                    <div className="flex items-center justify-between text-muted mono text-[11px]">
                      <span>{formatBytes(item.file_size)}</span>
                      <span>{item.media_type || item.phase || ''}</span>
                    </div>
                    {item.error_message && (
                      <div style={{ color: 'var(--color-status-danger-text)' }}>{item.error_message}</div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[13px] font-semibold mb-2">
                最近事件 ({detail.events?.length ?? 0})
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
