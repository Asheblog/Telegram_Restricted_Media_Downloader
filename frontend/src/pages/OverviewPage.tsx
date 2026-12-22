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
import { countRunningOrQueuedWatchTasks, describeTaskProgress } from '../lib/taskProgress';
import { getSettingValue } from '../lib/settingsPatch';
import { useI18n } from '../contexts/I18nContext';
import type { ViewKey } from '../lib/routes';
import type { MediaScanResponse } from './mediaArchiveModel';
import { overviewCopy } from './liveAuditCopy';

export function OverviewPage({ onNavigate }: { onNavigate: (v: ViewKey) => void }) {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { lang, t } = useI18n();
  const copy = overviewCopy[lang];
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
    queryFn: () => api.get<MediaScanResponse>('/api/media/scan?items_limit=50&orphans_limit=1'),
    refetchInterval: 30000,
  });

  const retryMutation = useMutation({
    mutationFn: (itemIds: number[]) => api.post('/api/media/retry', { item_ids: itemIds }),
    onSuccess: () => {
      notify(copy.retrySubmitted, 'success');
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
  const watchInlineActiveTasks = tasksQuery.data?.watch_inline_active_tasks ?? [];
  const watchStats = tasksQuery.data?.watch_inline_stats;
  const watchInlineActiveCount = watchStats ? countRunningOrQueuedWatchTasks(watchStats) : watchInlineActiveTasks.length;
  // Alternate sources so a burst of either task type cannot fill the whole preview.
  const combinedActiveTasks = Array.from({ length: 6 }, (_, i) => [
    ...activeTasks.slice(i, i + 1),
    ...watchInlineActiveTasks.slice(i, i + 1),
  ]).flat().slice(0, 6);
  const failedItems = (failedMediaQuery.data?.transfer_items.items ?? []).filter((it) => it.status === 'failure');
  const failedItemCount = taskStats?.failed_items ?? failedItems.length;

  const settingsData = (settingsQuery.data?.settings ?? {}) as Record<string, unknown>;
  const activeRemote =
    accountsQuery.data?.active ||
    String(getSettingValue(settingsData, 'global.target_profiles.pikpak.archive.remote', '') || '') ||
    'pikpak';

  const diskFreeBytes = Number(metrics.disk_free_bytes ?? 0);
  const diskPath = String(metrics.disk_path ?? '');
  const activeSpeed = Number(metrics.download_speed_bps ?? 0) + Number(metrics.upload_speed_bps ?? 0);

  const chartRows = stats?.chart_by_channel ?? [];
  const maxChannelTotal = Math.max(1, ...chartRows.map((r) => r.total));

  async function handleQuickRetryAll() {
    const ids = failedItems.map((i) => i.item_id);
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
          <h1 className="text-[20px] font-bold leading-7 text-primary">{t('navOverview')}</h1>
          <p className="text-[12px] text-secondary mt-0.5">
            {t('overviewSubtitle')}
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
            {t('refreshData')}
          </Button>
          <Button variant="primary" onClick={() => onNavigate('transfers')}>
            <Plus className="w-4 h-4" />
            {t('newTransferTask')}
          </Button>
        </div>
      </div>

      {/* 4 KPI StatCards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="space-y-1">
          <div className="text-[12px] text-secondary">{t('kpiActiveTasks')}</div>
          <div className="mono text-[24px] font-bold leading-[30px] text-accent">
            {(taskStats?.running_tasks ?? 0) + (taskStats?.pending_tasks ?? 0) + watchInlineActiveCount}
          </div>
          <div className="text-[12px] text-muted">
            {copy.taskCounts(taskStats?.running_tasks ?? 0, taskStats?.pending_tasks ?? 0, taskStats?.paused_tasks ?? 0)}
            {watchInlineActiveCount > 0 ? ` · ${copy.watchFallbackCount(watchInlineActiveCount)}` : ''}
          </div>
        </Card>
        <Card className="space-y-1">
          <div className="text-[12px] text-secondary">{t('kpi7dDownloads')}</div>
          <div className="mono text-[24px] font-bold leading-[30px] text-[var(--color-status-success-text)]">
            {stats?.summary?.downloads_total ?? 0}
          </div>
          <div className="text-[12px] text-muted">
            {t('kpiSuccessRateFail')} {stats?.summary?.success_rate ?? 0}% · {t('kpiFailed')} {stats?.summary?.failure_count ?? 0}
          </div>
        </Card>
        <Card className="space-y-1">
          <div className="text-[12px] text-secondary">{t('kpiCompletedTotal')}</div>
          <div className="mono text-[24px] font-bold leading-[30px] text-primary">
            {taskStats?.completed_tasks ?? 0}
            <span className="text-[14px] font-normal text-muted"> / {taskStats?.total_tasks ?? 0}</span>
          </div>
          <div className="text-[12px] text-muted">
            {t('kpiTotalFailedTasks')} {taskStats?.failed_tasks ?? 0} {t('unitItems')}
          </div>
        </Card>
        <button
          type="button"
          className="bg-surface border border-line rounded-[12px] p-4 space-y-1 text-left cursor-pointer hover:border-[var(--color-status-danger-text)]/50 transition-colors"
          onClick={() => onNavigate('media')}
        >
          <span className="block text-[12px] text-secondary">{t('kpiFailedItems')}</span>
          <span className="text-[24px] font-bold leading-[30px] text-[var(--color-status-danger-text)] flex items-baseline gap-1">
            <span className="mono">{failedItemCount}</span>
            <span className="text-[13px] font-normal text-muted">{t('unitItems')}</span>
          </span>
          <span className="block text-[12px] text-muted">{t('kpiClickToRetry')}</span>
        </button>
      </div>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Left 8 cols */}
        <div className="xl:col-span-8 space-y-4 min-w-0">
          {/* Throughput & Media Distribution */}
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-primary">{t('throughputTitle')}</h2>
              <span className="mono text-[12px] text-secondary">
                {t('throughputSummary')} {stats?.summary?.downloads_total ?? 0} {t('unitItems')} · {t('throughputChannelsCovered')} {stats?.summary?.channels ?? 0} {t('unitChannels')}
              </span>
            </div>

            {chartRows.length === 0 ? (
              <div className="h-[140px] flex items-center justify-center text-[13px] text-muted">
                {t('throughputNoData')}
              </div>
            ) : (
              <div className="h-[160px] flex items-end gap-3 pt-4 overflow-x-auto">
                {chartRows.slice(0, 8).map((row, idx) => {
                  const h = Math.max(16, Math.round((row.total / maxChannelTotal) * 110));
                  const channel = row.is_other ? copy.otherChannels : row.channel;
                  const isLast = idx === chartRows.length - 1;
                  return (
                    <div key={row.is_other ? 'other-channels' : `channel:${row.channel}`} className="flex-1 min-w-[66px] flex flex-col items-center gap-1.5">
                      <span className="mono text-[11px] text-secondary">{row.total} {t('unitItems')}</span>
                      <div
                        className="w-full max-w-[46px] rounded-[6px] transition-all"
                        style={{
                          height: `${h}px`,
                          backgroundColor: isLast
                            ? 'var(--color-brand-primary)'
                            : 'var(--color-status-running-bg)',
                        }}
                        title={`${channel}: ${t('filterSuccess')} ${row.success} / ${t('kpiFailed')} ${row.failure} / ${t('filterSkipped')} ${row.skip}`}
                      />
                      <span className="mono text-[11px] text-muted truncate max-w-[80px]" title={channel}>
                        {channel}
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
                    ● {t('kpiSuccessRateFail')} {stats?.summary?.success_rate ?? 0}%
                  </span>
                  <span className="text-[var(--color-status-danger-text)]">
                    ● {t('kpiFailed')} {stats?.summary?.failure_count ?? 0} {t('unitItems')}
                  </span>
                  <span className="text-secondary">
                    ● {t('filterSkipped')} {stats?.summary?.skip_count ?? 0} {t('unitItems')}
                  </span>
                </div>
              </div>
            )}
          </Card>

          {/* Active & Queued Tasks */}
          <Card className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-primary">{t('activeTasksTitle')}</h2>
              <button
                type="button"
                onClick={() => onNavigate('transfers')}
                className="text-[12px] text-accent hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                {t('viewAllTasks')} <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            {combinedActiveTasks.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-muted">
                {t('noActiveTasks')}
              </div>
            ) : (
              <div className="space-y-2.5">
                {combinedActiveTasks.map((task) => {
                  const progress = describeTaskProgress(task, lang);
                  const isFallbackWatch = progress.isWatchInline;
                  const speed = progress.speedBps;
                  const speedLabel = speed > 0 ? formatSpeed(speed) : '';
                  const progressText = isFallbackWatch
                    ? (progress.summaryText || `${task.completed_items} / ${task.total_items} (${task.progress_percent}%)`)
                    : `${task.completed_items} / ${task.total_items} (${task.progress_percent}%)${progress.summaryText ? ` · ${progress.summaryText}` : ''}${speedLabel && !progress.summaryText.includes(speedLabel) ? ` · ${speedLabel}` : ''}`;
                  return (
                    <div
                      key={task.id}
                      className="rounded-[8px] bg-subtle px-3 py-2.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="mono text-[12px] text-accent">#{task.id}</span>
                          <span
                            className="text-[13px] font-medium text-primary truncate max-w-[260px]"
                            title={isFallbackWatch ? (task.display_file_name || task.source_link) : task.source_link}
                          >
                            {isFallbackWatch ? (task.display_file_name || task.source_link) : task.source_link}
                          </span>
                          {isFallbackWatch && (
                            <StatusBadge kind="archive" label={t('watchFallbackBadge')} />
                          )}
                          <StatusBadge status={task.status} />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="mono text-[12px] text-secondary">
                            {progressText}
                          </span>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => onNavigate(isFallbackWatch ? 'watches' : 'transfers')}
                          >
                            {isFallbackWatch ? t('viewWatches') : t('detail')}
                          </Button>
                        </div>
                      </div>
                      <ProgressBar percent={progress.barPercent} />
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
            <h2 className="text-[15px] font-semibold text-primary">{t('channelHealthTitle')}</h2>
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Send className="w-4 h-4 text-accent" />
                  <div>
                    <div className="text-[13px] font-medium">{t('telegramSession')}</div>
                    <div className="text-[11px] text-muted">{t('telegramSessionDesc')}</div>
                  </div>
                </div>
                <StatusBadge kind="completed" label={t('statusReady')} />
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-[var(--color-status-archive-text)]" />
                  <div>
                    <div className="text-[13px] font-medium">{t('pikpakRclone')}</div>
                    <div className="mono text-[11px] text-muted">{activeRemote}</div>
                  </div>
                </div>
                <StatusBadge
                  kind={accountsQuery.data ? 'completed' : 'info'}
                  label={accountsQuery.data ? t('statusConfigured') : t('statusChecking')}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-secondary" />
                  <div>
                    <div className="text-[13px] font-medium">{t('sqlitePersistence')}</div>
                    <div className="text-[11px] text-muted">{t('sqlitePersistenceDesc')}</div>
                  </div>
                </div>
                <StatusBadge kind="completed" label={t('statusNormal')} />
              </div>
            </div>

            {/* Disk & Speed Health */}
            <div className="pt-2 border-t border-line-subtle space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-secondary">{t('diskFreeSpace')}</span>
                <span className="mono text-primary" title={diskPath}>
                  {diskFreeBytes > 0 ? formatBytes(diskFreeBytes) : '—'}
                </span>
              </div>
              {diskPath && (
                <div className="text-[11px] text-muted mono truncate" title={diskPath}>
                  {t('diskProbePath')}: {diskPath}
                </div>
              )}
              {activeSpeed > 0 && (
                <div className="flex items-center justify-between text-[12px] pt-1">
                  <span className="text-secondary">{t('currentTransferSpeed')}</span>
                  <span className="mono text-accent">{formatSpeed(activeSpeed)}</span>
                </div>
              )}
            </div>
          </Card>

          {/* Failed Items Quick Retry */}
          <Card className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-primary">{t('quickRetryFailedTitle')}</h2>
              {failedItems.length > 0 && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={retrying || retryMutation.isPending}
                  onClick={() => void handleQuickRetryAll()}
                >
                  <Activity className="w-3.5 h-3.5" />
                  {t('quickRetryOne')} ({failedItems.length})
                </Button>
              )}
            </div>

            {failedItems.length === 0 ? (
              <div className="py-6 text-center text-[13px] text-muted flex flex-col items-center gap-1.5">
                <AlertCircle className="w-5 h-5 opacity-60" />
                {t('noFailedItemsNow')}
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
                      {item.file_name || `${copy.item} #${item.item_id}`}
                    </div>
                    <div
                      className="text-[12px] line-clamp-2"
                      style={{ color: 'var(--color-status-danger-text)' }}
                    >
                      {item.error_message || copy.retryableFailure}
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="mono text-[11px] text-secondary truncate">
                        {item.source_link?.replace(/^https?:\/\//, '') || `${copy.task} #${item.task_id}`}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={retryMutation.isPending}
                        onClick={() => retryMutation.mutate([item.item_id])}
                      >
                        {t('retry')}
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
