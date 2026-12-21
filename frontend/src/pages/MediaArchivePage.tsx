import { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  RefreshCw,
  Trash2,
  RotateCcw,
  Play,
  Square,
  Scan,
  Sparkles,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  MediaScanResponse,
  MediaItemEntry,
  DownloadRecordsResponse,
  ArchiveAuthorChannel,
  ArchiveAuthorJob,
  ArchivePlanMove,
} from '../api/types';
import {
  Button,
  Card,
  StatusBadge,
  SegmentedTabs,
  Select,
  Checkbox,
  ProgressBar,
  EmptyState,
  useToast,
} from '../components/ui';
import { formatBytes, formatTime, compactSourceLink } from '../lib/format';

type MediaTab = 'media' | 'records' | 'archive';

export function MediaArchivePage({ initialTab = 'media' }: { initialTab?: MediaTab }) {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [tab, setTab] = useState<MediaTab>(initialTab);

  // Media Management state
  const [selectedItemIds, setSelectedItemIds] = useState<Set<number>>(new Set());
  const [selectedOrphans, setSelectedOrphans] = useState<Set<string>>(new Set());

  // Download records pagination
  const [recOffset, setRecOffset] = useState(0);
  const recLimit = 50;

  // Archive Author state
  const [selectedChannel, setSelectedChannel] = useState('');
  const [onlyUnmatched, setOnlyUnmatched] = useState(false);

  const mediaQuery = useQuery({
    queryKey: ['media-scan'],
    queryFn: () => api.get<MediaScanResponse>('/api/media/scan?items_limit=100&orphans_limit=100'),
    refetchInterval: 25000,
  });

  const recordsQuery = useQuery({
    queryKey: ['download-records', recOffset],
    queryFn: () =>
      api.get<DownloadRecordsResponse>(`/api/download-records?limit=${recLimit}&offset=${recOffset}`),
    enabled: tab === 'records',
  });

  const cleanupLogsQuery = useQuery({
    queryKey: ['cleanup-logs'],
    queryFn: () => api.get<{ logs: Array<Record<string, unknown>> }>('/api/media/cleanup-logs'),
    enabled: tab === 'media',
  });

  const channelsQuery = useQuery({
    queryKey: ['archive-author-channels'],
    queryFn: () => api.get<{ channels: ArchiveAuthorChannel[] }>('/api/archive/author-channels'),
    enabled: tab === 'archive',
  });

  const activeJobQuery = useQuery({
    queryKey: ['archive-author-job', selectedChannel],
    queryFn: () =>
      api.get<ArchiveAuthorJob>(
        selectedChannel
          ? `/api/archive/author-job?active=1&channel_folder=${encodeURIComponent(selectedChannel)}`
          : '/api/archive/author-job?active=1',
      ),
    enabled: tab === 'archive',
    refetchInterval: 5000,
  });

  const planQuery = useQuery({
    queryKey: ['archive-author-plan', selectedChannel],
    queryFn: () =>
      api.get<{ moves?: ArchivePlanMove[]; items?: ArchivePlanMove[] }>(
        `/api/archive/author-plan-moves?channel_folder=${encodeURIComponent(selectedChannel)}&offset=0&limit=100`,
      ),
    enabled: tab === 'archive' && Boolean(selectedChannel),
    retry: false,
  });

  const scanArchiveMutation = useMutation({
    mutationFn: () =>
      api.post<ArchiveAuthorJob>('/api/archive/author-scan', { channel_folder: selectedChannel }),
    onSuccess: () => {
      notify('已启动网盘目录扫描', 'success');
      void queryClient.invalidateQueries({ queryKey: ['archive-author-job'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const resolveArchiveMutation = useMutation({
    mutationFn: () =>
      api.post('/api/archive/author-resolve', {
        channel_folder: selectedChannel,
        scope: onlyUnmatched ? 'unmatched' : 'all',
      }),
    onSuccess: () => {
      notify('已重新解析作者匹配', 'success');
      void queryClient.invalidateQueries({ queryKey: ['archive-author-job'] });
      void queryClient.invalidateQueries({ queryKey: ['archive-author-plan'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const executeArchiveMutation = useMutation({
    mutationFn: () =>
      api.post<ArchiveAuthorJob>('/api/archive/author-reorganize', {
        channel_folder: selectedChannel,
        mode: 'all',
      }),
    onSuccess: () => {
      notify('归档整理任务已启动', 'success');
      void queryClient.invalidateQueries({ queryKey: ['archive-author-job'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const stopArchiveMutation = useMutation({
    mutationFn: (jobId: string) => api.post('/api/archive/author-job/stop', { job_id: jobId }),
    onSuccess: () => {
      notify('已发送停止指令', 'info');
      void queryClient.invalidateQueries({ queryKey: ['archive-author-job'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const retryMutation = useMutation({
    mutationFn: (itemIds: number[]) => api.post('/api/media/retry', { item_ids: itemIds }),
    onSuccess: (res) => {
      const retried = (res as { retried_items?: number })?.retried_items;
      notify(
        retried !== undefined ? `已重试 ${retried} 个失败项` : '已触发失败项重试',
        'success',
      );
      setSelectedItemIds(new Set());
      void queryClient.invalidateQueries({ queryKey: ['media-scan'] });
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const cleanupMutation = useMutation({
    mutationFn: (payload: { item_ids: number[]; file_paths: string[] }) =>
      api.post('/api/media/cleanup', payload),
    onSuccess: () => {
      notify('选中文件清理完成', 'success');
      setSelectedItemIds(new Set());
      setSelectedOrphans(new Set());
      void queryClient.invalidateQueries({ queryKey: ['media-scan'] });
      void queryClient.invalidateQueries({ queryKey: ['cleanup-logs'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const clearRecordsMutation = useMutation({
    mutationFn: () => api.delete('/api/download-records'),
    onSuccess: () => {
      notify('下载记录已清空', 'success');
      void queryClient.invalidateQueries({ queryKey: ['download-records'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const allItems = mediaQuery.data?.items ?? [];
  const orphans = mediaQuery.data?.orphans ?? [];
  const retryableItems = useMemo(
    () => allItems.filter((it) => it.can_retry !== false && (it.status === 'failure' || it.error_message)),
    [allItems],
  );
  const cleanableItems = useMemo(
    () => allItems.filter((it) => it.can_cleanup !== false),
    [allItems],
  );
  const totalCleanableSize = Number(mediaQuery.data?.total_cleanable_size ?? 0);

  const selectedRetryingIds = useMemo(
    () => Array.from(selectedItemIds).filter((id) => retryableItems.some((r) => r.item_id === id)),
    [selectedItemIds, retryableItems],
  );

  const channels = channelsQuery.data?.channels ?? [];
  const activeJob = activeJobQuery.data;
  const jobId = activeJob?.job_id || activeJob?.id || '';
  const isJobRunning = activeJob?.status === 'running' || activeJob?.status === 'pending';
  const planMoves = planQuery.data?.moves ?? planQuery.data?.items ?? [];

  useEffect(() => {
    if (tab === 'archive' && selectedChannel && activeJob?.status === 'success') {
      void queryClient.invalidateQueries({ queryKey: ['archive-author-plan'] });
    }
  }, [activeJob?.id, activeJob?.status, selectedChannel, tab, queryClient]);

  function toggleItem(id: number) {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleOrphan(path: string) {
    setSelectedOrphans((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function selectAllFailed() {
    const failed = allItems.filter((it) => it.status === 'failure' || it.can_retry).map((it) => it.item_id);
    setSelectedItemIds(new Set(failed));
  }

  function handleRetrySelected() {
    const ids = selectedRetryingIds.length ? selectedRetryingIds : retryableItems.map((r) => r.item_id);
    if (!ids.length) {
      notify('当前没有可重试的失败项', 'info');
      return;
    }
    retryMutation.mutate(ids);
  }

  function handleCleanupSelected() {
    const itemIds = Array.from(selectedItemIds).filter((id) =>
      cleanableItems.some((c) => c.item_id === id),
    );
    const filePaths = Array.from(selectedOrphans);
    if (!itemIds.length && !filePaths.length) {
      notify('请先勾选要清理的文件或遗留文件', 'warning');
      return;
    }
    cleanupMutation.mutate({ item_ids: itemIds, file_paths: filePaths });
  }

  const hasBatchSelection = selectedItemIds.size > 0 || selectedOrphans.size > 0;

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">媒体与归档</h1>
          <p className="text-[12px] text-secondary mt-0.5">
            本地媒体扫描清理、失败项重试、下载记录与 PikPak 作者归档整理
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => void mediaQuery.refetch()}>
            <RefreshCw className="w-3.5 h-3.5" />
            扫描可清理文件
          </Button>
          <Button
            variant="danger"
            disabled={cleanupMutation.isPending}
            onClick={handleCleanupSelected}
          >
            <Trash2 className="w-3.5 h-3.5" />
            清理选中 ({selectedItemIds.size + selectedOrphans.size})
          </Button>
          <Button
            variant="primary"
            disabled={retryMutation.isPending}
            onClick={handleRetrySelected}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            重试选中失败项 ({selectedRetryingIds.length || retryableItems.length})
          </Button>
        </div>
      </div>

      <SegmentedTabs<MediaTab>
        value={tab}
        onChange={setTab}
        items={[
          { key: 'media', label: '媒体管理与失败重试', badge: allItems.length },
          { key: 'records', label: '下载记录' },
          { key: 'archive', label: 'PikPak 归档整理' },
        ]}
      />

      {tab === 'media' && (
        <>
          {/* Metric Strip */}
          <Card className="flex flex-wrap items-center gap-x-7 gap-y-2 py-3">
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-secondary">可清理文件</span>
              <span className="text-[13px] font-semibold text-primary mono">{cleanableItems.length} 个</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-secondary">总占用大小</span>
              <span className="text-[13px] font-semibold text-accent mono">
                {formatBytes(totalCleanableSize || cleanableItems.reduce((s, it) => s + Number(it.file_size || 0), 0))}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-secondary">失败待重试</span>
              <span className="text-[13px] font-semibold text-[var(--color-status-danger-text)] mono">
                {retryableItems.length} 项
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-secondary">自动保留策略</span>
              <span className="text-[13px] font-semibold text-secondary mono">
                {mediaQuery.data?.retention_days ?? 7} 天
              </span>
            </div>
          </Card>

          {/* Media Table Card */}
          <Card padded={false} className="overflow-hidden">
            <div className="px-4 py-2.5 border-b border-line flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-primary">转存任务文件</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={selectAllFailed}
                  className="text-[12px] text-accent hover:underline cursor-pointer"
                >
                  全选失败项 ({retryableItems.length})
                </button>
                {selectedItemIds.size > 0 && (
                  <span className="text-[12px] text-secondary">已选 {selectedItemIds.size} 项</span>
                )}
              </div>
            </div>

            {allItems.length === 0 ? (
              <EmptyState
                title="暂无可扫描的媒体文件"
                description="执行转存或下载任务后，可在此清理本地缓存与重试失败项。"
              />
            ) : (
              <div className="divide-y divide-line-subtle">
                {allItems.map((item) => {
                  const checked = selectedItemIds.has(item.item_id);
                  const isFailed = item.status === 'failure' || Boolean(item.error_message);
                  const canRetry = item.can_retry !== false && isFailed;
                  return (
                    <div
                      key={item.item_id}
                      className={`flex flex-col sm:flex-row sm:items-center gap-2.5 px-4 py-3 transition-colors ${
                        checked ? 'bg-accent-soft' : ''
                      }`}
                    >
                      <div className="flex items-start gap-2.5 flex-1 min-w-0">
                        <div className="pt-0.5">
                          <Checkbox
                            checked={checked}
                            onChange={() => toggleItem(item.item_id)}
                            label="选择文件"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-primary truncate" title={item.file_name}>
                            {item.file_name || `Item #${item.item_id}`}
                          </div>
                          {item.error_message && (
                            <div
                              className="text-[12px] mt-0.5 break-words"
                              style={{ color: 'var(--color-status-danger-text)' }}
                            >
                              失败原因：{item.error_message}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-2 sm:hidden mt-1 text-[11px] text-muted mono">
                            <span>{formatBytes(item.file_size)}</span>
                            <span>{compactSourceLink(item.source_link)}</span>
                          </div>
                        </div>
                      </div>

                      <div className="hidden sm:block w-[86px] text-right mono text-[12px] text-primary shrink-0">
                        {formatBytes(item.file_size)}
                      </div>

                      <div className="shrink-0 sm:w-[88px]">
                        <StatusBadge status={item.status} />
                      </div>

                      <div className="hidden lg:block w-[200px] truncate mono text-[12px] text-accent shrink-0" title={item.source_link}>
                        {compactSourceLink(item.source_link)}
                      </div>

                      <div className="flex items-center justify-end gap-1.5 shrink-0">
                        {canRetry && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={retryMutation.isPending}
                            onClick={() => retryMutation.mutate([item.item_id])}
                          >
                            重试
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Orphan Files Section */}
          {orphans.length > 0 && (
            <Card className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[14px] font-semibold">遗留文件 ({orphans.length})</h3>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setSelectedOrphans(new Set(orphans.map((o) => o.file_path)))}
                >
                  全选遗留文件
                </Button>
              </div>
              <div className="space-y-1.5">
                {orphans.map((o) => (
                  <div key={o.file_path} className="flex items-center gap-2.5 rounded-[8px] bg-subtle px-3 py-2 text-[12px]">
                    <Checkbox
                      checked={selectedOrphans.has(o.file_path)}
                      onChange={() => toggleOrphan(o.file_path)}
                    />
                    <span className="mono text-primary truncate flex-1">{o.file_path}</span>
                    <span className="mono text-muted shrink-0">{formatBytes(o.file_size)}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* Cleanup Logs Preview */}
          {(cleanupLogsQuery.data?.logs ?? []).length > 0 && (
            <Card className="space-y-2">
              <div className="text-[13px] font-semibold">最近清理日志</div>
              <div className="space-y-1">
                {(cleanupLogsQuery.data?.logs ?? []).slice(0, 8).map((log, i) => (
                  <div key={i} className="text-[12px] flex items-center justify-between gap-2 text-secondary py-1 border-b border-line-subtle last:border-0">
                    <span className="truncate mono">{String(log.file_path || log.reason || '')}</span>
                    <span className="mono text-[11px] text-muted shrink-0">
                      {formatTime(String(log.created_at || ''))}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* Mobile & Desktop Sticky Batch Action Bar */}
          {hasBatchSelection && (
            <div className="fixed lg:sticky bottom-[64px] lg:bottom-4 inset-x-0 z-30 mx-3 lg:mx-0 rounded-[10px] border border-line bg-surface px-3.5 py-2.5 shadow-lg flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium">
                已选 {selectedItemIds.size + selectedOrphans.size} 项
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setSelectedItemIds(new Set());
                    setSelectedOrphans(new Set());
                  }}
                >
                  取消
                </Button>
                <Button size="sm" variant="danger" disabled={cleanupMutation.isPending} onClick={handleCleanupSelected}>
                  清理选中
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={retryMutation.isPending || selectedRetryingIds.length === 0}
                  onClick={() => retryMutation.mutate(selectedRetryingIds)}
                >
                  重试失败 ({selectedRetryingIds.length})
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'records' && (
        <Card padded={false} className="overflow-hidden">
          <div className="px-4 py-3 border-b border-line flex items-center justify-between">
            <span className="text-[13px] font-semibold">
              下载记录（共 {recordsQuery.data?.total ?? 0} 条）
            </span>
            <Button
              size="sm"
              variant="danger"
              disabled={clearRecordsMutation.isPending}
              onClick={() => clearRecordsMutation.mutate()}
            >
              清空记录
            </Button>
          </div>
          {(recordsQuery.data?.records ?? []).length === 0 ? (
            <EmptyState title="暂无下载记录" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-subtle text-[12px] text-muted">
                    <th className="py-2.5 px-3.5 font-normal">消息 ID</th>
                    <th className="py-2.5 px-3 font-normal">文件</th>
                    <th className="py-2.5 px-3 font-normal">大小</th>
                    <th className="py-2.5 px-3 font-normal">频道</th>
                    <th className="py-2.5 px-3 font-normal">更新时间</th>
                  </tr>
                </thead>
                <tbody>
                  {(recordsQuery.data?.records ?? []).map((rec) => (
                    <tr key={rec.id} className="border-t border-line-subtle">
                      <td className="py-2.5 px-3.5 mono text-[12px] text-accent">{rec.source_message_id}</td>
                      <td className="py-2.5 px-3 text-[13px] truncate max-w-[280px]">
                        {rec.file_name || rec.local_path}
                      </td>
                      <td className="py-2.5 px-3 mono text-[12px]">{formatBytes(rec.file_size)}</td>
                      <td className="py-2.5 px-3 mono text-[12px] text-secondary">{rec.source_chat_id}</td>
                      <td className="py-2.5 px-3 mono text-[12px] text-muted">{formatTime(rec.updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="px-4 py-3 border-t border-line flex items-center justify-between text-[12px] text-secondary">
            <span>
              第 {recOffset + 1} – {Math.min(recOffset + recLimit, recordsQuery.data?.total ?? 0)} 条
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={recOffset <= 0}
                onClick={() => setRecOffset((o) => Math.max(0, o - recLimit))}
              >
                上一页
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={recOffset + recLimit >= (recordsQuery.data?.total ?? 0)}
                onClick={() => setRecOffset((o) => o + recLimit)}
              >
                下一页
              </Button>
            </div>
          </div>
        </Card>
      )}

      {tab === 'archive' && (
        <div className="space-y-4">
          <Card className="space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <Select
                value={selectedChannel}
                onChange={(e) => setSelectedChannel(e.target.value)}
                className="w-full sm:w-[280px]"
              >
                <option value="">选择频道文件夹</option>
                {channels.map((ch) => (
                  <option key={ch.channel_folder} value={ch.channel_folder}>
                    {ch.channel_folder} ({ch.total_files ?? 0} 文件)
                  </option>
                ))}
              </Select>
              <label className="inline-flex items-center gap-1.5 text-[12px] text-secondary cursor-pointer">
                <Checkbox checked={onlyUnmatched} onChange={setOnlyUnmatched} />
                仅解析未识别
              </label>
              <div className="ml-auto flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!selectedChannel || scanArchiveMutation.isPending}
                  onClick={() => scanArchiveMutation.mutate()}
                >
                  <Scan className="w-3.5 h-3.5" />
                  扫描网盘目录
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!selectedChannel || resolveArchiveMutation.isPending}
                  onClick={() => resolveArchiveMutation.mutate()}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  重新解析作者
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!selectedChannel || executeArchiveMutation.isPending || isJobRunning}
                  onClick={() => executeArchiveMutation.mutate()}
                >
                  全部迁移
                </Button>
                {isJobRunning && jobId && (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => stopArchiveMutation.mutate(jobId)}
                  >
                    <Square className="w-3 h-3" />
                    停止
                  </Button>
                )}
              </div>
            </div>

            {activeJob && (
              <div className="space-y-2 rounded-[8px] bg-subtle p-3">
                <div className="flex items-center justify-between text-[12px]">
                  <div className="flex items-center gap-2">
                    <StatusBadge
                      kind={
                        activeJob.status === 'running'
                          ? 'archive'
                          : activeJob.status === 'completed' || activeJob.status === 'success'
                            ? 'completed'
                            : activeJob.status === 'failure'
                              ? 'failed'
                              : 'paused'
                      }
                      label={activeJob.phase || activeJob.status || '归档状态'}
                    />
                    <span className="text-secondary">{activeJob.message || '就绪'}</span>
                  </div>
                  <span className="mono text-primary">
                    {activeJob.current_count ?? 0} / {activeJob.total_count ?? 0} ({activeJob.percent ?? 0}%)
                  </span>
                </div>
                <ProgressBar
                  percent={activeJob.percent ?? 0}
                  color="var(--color-status-archive-text)"
                />
                {activeJob.error && (
                  <div className="text-[12px] text-[var(--color-status-danger-text)]">{activeJob.error}</div>
                )}
              </div>
            )}
          </Card>

          <Card padded={false} className="overflow-hidden">
            <div className="px-4 py-3 border-b border-line flex items-center justify-between">
              <span className="text-[13px] font-semibold">迁移计划预览</span>
              {planMoves.length > 0 && (
                <span className="mono text-[12px] text-muted">{planMoves.length} 项</span>
              )}
            </div>
            {!selectedChannel ? (
              <EmptyState title="请先选择频道文件夹" description="支持扫描网盘目录、重新解析作者与批量按作者迁移。" />
            ) : planMoves.length === 0 ? (
              <EmptyState title="暂无待迁移计划" description="点击上方「扫描网盘目录 / 重新解析作者」生成迁移计划。" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-subtle text-[12px] text-muted">
                      <th className="py-2 px-3.5 font-normal">主贴 ID</th>
                      <th className="py-2 px-3 font-normal">识别作者</th>
                      <th className="py-2 px-3 font-normal">原路径 → 目标路径</th>
                      <th className="py-2 px-3 font-normal">动作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {planMoves.map((mv, i) => (
                      <tr key={i} className="border-t border-line-subtle text-[12px]">
                        <td className="py-2 px-3.5 mono text-accent">#{mv.source_message_id ?? '—'}</td>
                        <td className="py-2 px-3 font-medium">{mv.author || '未识别'}</td>
                        <td className="py-2 px-3 mono text-secondary">
                          {mv.original_path} → {mv.target_path}
                        </td>
                        <td className="py-2 px-3">
                          <StatusBadge kind="archive" label={mv.action || '迁移'} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

export type { MediaItemEntry, Play };
