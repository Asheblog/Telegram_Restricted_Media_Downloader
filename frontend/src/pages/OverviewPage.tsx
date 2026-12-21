import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  RefreshCw,
  Plus,
  Database,
  Send,
  Cloud,
} from 'lucide-react';
import { api, withTzQuery } from '../api/client';
import type {
  TasksResponse,
  StatisticsResponse,
  MediaScanResponse,
  SettingsPayload,
  PikPakAccountsResponse,
} from '../api/types';
import {
  Button,
  Card,
  StatusBadge,
  ProgressBar,
  useToast,
} from '../components/ui';
import { formatBytes, formatSpeed } from '../lib/format';
import { getSettingValue } from '../lib/settingsPatch';
import type { ViewKey } from '../lib/routes';

export function OverviewPage({ onNavigate }: { onNavigate: (v: ViewKey) => void }) {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [retrying, setRetrying] = useState(false);

  const tasksQuery = useQuery({
    queryKey: ['tasks'],
    queryFn: () => api.get<TasksResponse>('/api/tasks'),
    refetchInterval: 15000,
  });

  const statsQuery = useQuery({
    queryKey: ['statistics'],
    queryFn: () => api.get<StatisticsResponse>(withTzQuery('/api/statistics')),
    refetchInterval: 30000,
  });

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsPayload>('/api/settings'),
  });

  const accountsQuery = useQuery({
    queryKey: ['pikpak-accounts'],
    queryFn: () => api.get<PikPakAccountsResponse>('/api/setup/rclone/accounts'),
    retry: 1,
  });

  const failedMediaQuery = useQuery({
    queryKey: ['media-scan-failed'],
    queryFn: () => api.get<MediaScanResponse>('/api/media/scan?items_limit=50'),
    refetchInterval: 30000,
  });

  const retryMutation = useMutation({
    mutationFn: (itemIds: number[]) => api.post('/api/media/retry', { item_ids: itemIds }),
    onSuccess: () => {
      notify('已触发失败项重试', 'success');
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
      void queryClient.invalidateQueries({ queryKey: ['media-scan-failed'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const tasks = tasksQuery.data?.tasks ?? [];
  const taskStats = tasksQuery.data?.task_stats;
  const metrics = tasksQuery.data?.metrics ?? {};
  const stats = statsQuery.data;

  const activeTasks = tasks.filter((t) => t.status === 'running' || t.status === 'pending');
  const failedItems = (failedMediaQuery.data?.items ?? []).filter(
    (it) => it.status === 'failure' || it.can_retry,
  );
  const failedItemCount = taskStats?.failed_items ?? failedItems.length;

  const settingsData = (settingsQuery.data?.settings ?? {}) as Record<string, unknown>;
  const activeRemote =
    accountsQuery.data?.active_remote ||
    String(getSettingValue(settingsData, 'global.target_profiles.pikpak.archive.remote', '') || '') ||
    'pikpak';

  const diskFreeBytes = Number(metrics.disk_free_bytes ?? 0);
  const diskPath = String(metrics.disk_path ?? '');
  const activeSpeed = Number(metrics.download_speed_bps ?? 0) + Number(metrics.upload_speed_bps ?? 0);

  const chartRows = stats?.chart_by_channel ?? [];
  const maxChannelTotal = Math.max(1, ...chartRows.map((r) => r.total));

  async function handleQuickRetryAll() {
    const ids = failedItems.filter((i) => i.can_retry !== false).map((i) => i.item_id).slice(0, 50);
    if (!ids.length) {
      onNavigate('media');
      return;
    }
    setRetrying(true);
    try {
      await retryMutation.mutateAsync(ids);
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Single-row Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">工作台概览</h1>
          <p className="text-[12px] text-secondary mt-0.5">
            实时监控转存吞吐、运行中任务、监听规则与通道健康
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              void queryClient.invalidateQueries();
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            刷新数据
          </Button>
          <Button variant="primary" onClick={() => onNavigate('transfers')}>
            <Plus className="w-4 h-4" />
            新建转存任务
          </Button>
        </div>
      </div>

      {/* 4 KPI StatCards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="space-y-1">
          <div className="text-[12px] text-secondary">活跃转存任务</div>
          <div className="mono text-[24px] font-bold leading-[30px] text-accent">
            {(taskStats?.running_tasks ?? 0) + (taskStats?.pending_tasks ?? 0)}
          </div>
          <div className="text-[12px] text-muted">
            {taskStats?.running_tasks ?? 0} 运行中 · {taskStats?.pending_tasks ?? 0} 排队中 · {taskStats?.paused_tasks ?? 0} 已暂停
          </div>
        </Card>
        <Card className="space-y-1">
          <div className="text-[12px] text-secondary">近 7 日下载总量</div>
          <div className="mono text-[24px] font-bold leading-[30px] text-[var(--color-status-success-text)]">
            {stats?.summary?.downloads_total ?? 0}
          </div>
          <div className="text-[12px] text-muted">
            成功率 {stats?.summary?.success_rate ?? 0}% · 失败 {stats?.summary?.failure_count ?? 0}
          </div>
        </Card>
        <Card className="space-y-1">
          <div className="text-[12px] text-secondary">已完成 / 总转存任务</div>
          <div className="mono text-[24px] font-bold leading-[30px] text-primary">
            {taskStats?.completed_tasks ?? 0}
            <span className="text-[14px] font-normal text-muted"> / {taskStats?.total_tasks ?? 0}</span>
          </div>
          <div className="text-[12px] text-muted">
            累计失败任务 {taskStats?.failed_tasks ?? 0} 项
          </div>
        </Card>
        <Card
          className="space-y-1 cursor-pointer hover:border-[var(--color-status-danger-text)]/50 transition-colors"
          onClick={() => onNavigate('media')}
        >
          <div className="text-[12px] text-secondary">待处理失败项</div>
          <div className="mono text-[24px] font-bold leading-[30px] text-[var(--color-status-danger-text)]">
            {failedItemCount} 项
          </div>
          <div className="text-[12px] text-muted">点击直达媒体重试 →</div>
        </Card>
      </div>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Left 8 cols */}
        <div className="xl:col-span-8 space-y-4 min-w-0">
          {/* Throughput & Media Distribution */}
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-primary">近 7 日频道吞吐分布</h2>
              <span className="mono text-[12px] text-secondary">
                总计 {stats?.summary?.downloads_total ?? 0} 项 · 覆盖 {stats?.summary?.channels ?? 0} 个频道
              </span>
            </div>

            {chartRows.length === 0 ? (
              <div className="h-[140px] flex items-center justify-center text-[13px] text-muted">
                暂无近 7 日频道下载统计数据
              </div>
            ) : (
              <div className="h-[160px] flex items-end gap-3 pt-4 overflow-x-auto">
                {chartRows.slice(0, 8).map((row, idx) => {
                  const h = Math.max(16, Math.round((row.total / maxChannelTotal) * 110));
                  const isLast = idx === chartRows.length - 1;
                  return (
                    <div key={row.channel} className="flex-1 min-w-[66px] flex flex-col items-center gap-1.5">
                      <span className="mono text-[11px] text-secondary">{row.total} 项</span>
                      <div
                        className="w-full max-w-[46px] rounded-[6px] transition-all"
                        style={{
                          height: `${h}px`,
                          backgroundColor: isLast
                            ? 'var(--color-brand-primary)'
                            : 'var(--color-status-running-bg)',
                        }}
                        title={`${row.channel}: 成功 ${row.success} / 失败 ${row.failure} / 跳过 ${row.skip}`}
                      />
                      <span className="mono text-[11px] text-muted truncate max-w-[80px]" title={row.channel}>
                        {row.channel}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Stacked distribution bar */}
            {(stats?.summary?.downloads_total ?? 0) > 0 && (
              <div className="space-y-2 pt-2 border-t border-line-subtle">
                <div className="h-[10px] w-full rounded-full overflow-hidden flex bg-subtle">
                  <div
                    style={{
                      width: `${Math.max(2, stats?.summary?.success_rate ?? 0)}%`,
                      backgroundColor: 'var(--color-brand-primary)',
                    }}
                  />
                  <div
                    style={{
                      width: `${Math.min(96, ((stats?.summary?.failure_count ?? 0) / (stats?.summary?.downloads_total || 1)) * 100)}%`,
                      backgroundColor: 'var(--color-status-danger-text)',
                    }}
                  />
                  <div
                    style={{
                      width: `${Math.min(96, ((stats?.summary?.skip_count ?? 0) / (stats?.summary?.downloads_total || 1)) * 100)}%`,
                      backgroundColor: 'var(--color-status-neutral-text)',
                    }}
                  />
                </div>
                <div className="flex flex-wrap gap-4 text-[12px]">
                  <span className="text-accent">
                    ● 成功率 {stats?.summary?.success_rate ?? 0}%（{stats?.summary?.downloads_total ? Math.round(((stats.summary.downloads_total - stats.summary.failure_count - stats.summary.skip_count) * 100) / stats.summary.downloads_total) : 0}%）
                  </span>
                  <span className="text-[var(--color-status-danger-text)]">
                    ● 失败 {stats?.summary?.failure_count ?? 0} 项
                  </span>
                  <span className="text-secondary">
                    ● 跳过 {stats?.summary?.skip_count ?? 0} 项
                  </span>
                </div>
              </div>
            )}
          </Card>

          {/* Active & Queued Tasks */}
          <Card className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-primary">运行中与排队转存任务</h2>
              <button
                type="button"
                onClick={() => onNavigate('transfers')}
                className="text-[12px] text-accent hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                查看全部任务 <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            {activeTasks.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-muted">
                当前没有运行中或排队中的转存任务
              </div>
            ) : (
              <div className="space-y-2.5">
                {activeTasks.slice(0, 4).map((task) => {
                  const speed = Number(task.download_speed_bps || task.upload_speed_bps || 0);
                  return (
                    <div
                      key={task.id}
                      className="rounded-[8px] bg-subtle px-3 py-2.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="mono text-[12px] text-accent">#{task.id}</span>
                          <span className="text-[13px] font-medium text-primary truncate max-w-[260px]">
                            {task.source_link}
                          </span>
                          <StatusBadge status={task.status} />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="mono text-[12px] text-secondary">
                            {task.completed_items} / {task.total_items} ({task.progress_percent}%)
                            {speed > 0 ? ` · ${formatSpeed(speed)}` : ''}
                          </span>
                          <Button size="sm" variant="secondary" onClick={() => onNavigate('transfers')}>
                            详情
                          </Button>
                        </div>
                      </div>
                      <ProgressBar percent={task.progress_percent} />
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        {/* Right 4 cols */}
        <div className="xl:col-span-4 space-y-4 min-w-0">
          {/* Channel & Storage Health */}
          <Card className="space-y-3">
            <h2 className="text-[15px] font-semibold text-primary">通道与存储健康</h2>
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Send className="w-4 h-4 text-accent" />
                  <div>
                    <div className="text-[13px] font-medium">Telegram 会话</div>
                    <div className="text-[11px] text-muted">WebUI 与 Bot 接入</div>
                  </div>
                </div>
                <StatusBadge kind="completed" label="就绪" />
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-[var(--color-status-archive-text)]" />
                  <div>
                    <div className="text-[13px] font-medium">PikPak rclone</div>
                    <div className="mono text-[11px] text-muted">{activeRemote}</div>
                  </div>
                </div>
                <StatusBadge
                  kind={accountsQuery.data ? 'completed' : 'info'}
                  label={accountsQuery.data ? '已配置' : '检查中'}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-secondary" />
                  <div>
                    <div className="text-[13px] font-medium">SQLite 持久化</div>
                    <div className="text-[11px] text-muted">WAL 模式 · 后台线程维护</div>
                  </div>
                </div>
                <StatusBadge kind="completed" label="正常" />
              </div>
            </div>

            {/* Disk & Speed Health */}
            <div className="pt-2 border-t border-line-subtle space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-secondary">本地磁盘可用空间</span>
                <span className="mono text-primary" title={diskPath}>
                  {diskFreeBytes > 0 ? formatBytes(diskFreeBytes) : '—'}
                </span>
              </div>
              {diskPath && (
                <div className="text-[11px] text-muted mono truncate" title={diskPath}>
                  探测路径：{diskPath}
                </div>
              )}
              {activeSpeed > 0 && (
                <div className="flex items-center justify-between text-[12px] pt-1">
                  <span className="text-secondary">当前实时传输速率</span>
                  <span className="mono text-accent">{formatSpeed(activeSpeed)}</span>
                </div>
              )}
            </div>
          </Card>

          {/* Failed Items Quick Retry */}
          <Card className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-primary">失败项快捷处理</h2>
              {failedItems.length > 0 && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={retrying || retryMutation.isPending}
                  onClick={() => void handleQuickRetryAll()}
                >
                  <Activity className="w-3.5 h-3.5" />
                  一键重试 ({failedItems.length})
                </Button>
              )}
            </div>

            {failedItems.length === 0 ? (
              <div className="py-6 text-center text-[13px] text-muted flex flex-col items-center gap-1.5">
                <AlertCircle className="w-5 h-5 opacity-60" />
                当前无待处理失败项
              </div>
            ) : (
              <div className="space-y-2">
                {failedItems.slice(0, 3).map((item) => (
                  <div
                    key={item.item_id}
                    className="rounded-[8px] p-2.5 space-y-1.5"
                    style={{ backgroundColor: 'var(--color-status-danger-bg)' }}
                  >
                    <div className="text-[13px] font-medium text-primary truncate">
                      {item.file_name || `Item #${item.item_id}`}
                    </div>
                    <div
                      className="text-[12px] line-clamp-2"
                      style={{ color: 'var(--color-status-danger-text)' }}
                    >
                      {item.error_message || '转存失败，可重试'}
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="mono text-[11px] text-secondary truncate">
                        {item.source_link?.replace(/^https?:\/\//, '') || `Task #${item.task_id}`}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={retryMutation.isPending}
                        onClick={() => retryMutation.mutate([item.item_id])}
                      >
                        重试
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
