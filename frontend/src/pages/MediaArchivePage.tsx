import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Trash2, RotateCcw, Square, Scan, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import type { DownloadRecordsResponse } from '../api/types';
import {
  Button,
  Card,
  StatusBadge,
  SegmentedTabs,
  Select,
  Checkbox,
  ProgressBar,
  EmptyState,
  Modal,
  useToast,
} from '../components/ui';
import { formatBytes, formatTime, compactSourceLink } from '../lib/format';
import { useI18n, useMessage } from '../contexts/I18nContext';
import {
  ARCHIVE_BUCKETS,
  ARCHIVE_PAGE_SIZE,
  MEDIA_PAGE_SIZE,
  archiveActionLabel,
  archiveBucketCount,
  archiveBucketLabel,
  archivePlanQuery,
  mediaCleanupSummary,
  mediaItemPaths,
  mediaScanQuery,
  isMissingPlanError,
  retryResultNotice,
  type ArchiveJobResponse,
  type ArchivePlanResponse,
  type MediaCleanupResult,
  type MediaScanResponse,
  type RetryMediaItemsResult,
} from './mediaArchiveModel';

type MediaTab = 'media' | 'records' | 'archive';

function archiveTotalCount(summary: Record<string, number> | undefined): number {
  const data = summary || {};
  return (
    Number(data.move || 0) +
    Number(data.needs_confirm || 0) +
    Number(data.needs_review || 0) +
    Number(data.skip_already || 0) +
    Number(data.skip_nested || 0) +
    Number(data.skip_invalid || 0)
  );
}

function jobStatusKind(status: string | null | undefined): 'archive' | 'completed' | 'failed' | 'paused' | 'queued' {
  if (status === 'running') return 'archive';
  if (status === 'pending') return 'queued';
  if (status === 'completed' || status === 'success') return 'completed';
  if (status === 'failure') return 'failed';
  return 'paused';
}

function PageBar({
  offset,
  pageSize,
  shown,
  total,
  onPrev,
  onNext,
}: {
  offset: number;
  pageSize: number;
  shown: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
}) {
  const { t } = useI18n();
  const fmt = useMessage();
  return (
    <div className="px-4 py-3 border-t border-line flex flex-wrap items-center justify-between gap-2 text-[12px] text-secondary">
      <span>
        {fmt('mediaPageRange', {
          range: total > 0 ? `${offset + 1}–${Math.min(offset + shown, total)}` : '0',
          total,
        })}
      </span>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={offset <= 0} onClick={onPrev}>
          {t('prevPage')}
        </Button>
        <Button size="sm" variant="secondary" disabled={offset + pageSize >= total} onClick={onNext}>
          {t('nextPage')}
        </Button>
      </div>
    </div>
  );
}

export function MediaArchivePage({ initialTab = 'media' }: { initialTab?: MediaTab }) {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { t } = useI18n();
  const fmt = useMessage();
  const [tab, setTab] = useState<MediaTab>(initialTab);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // Media Management state
  const [selectedItemIds, setSelectedItemIds] = useState<Set<number>>(new Set());
  const [selectedOrphans, setSelectedOrphans] = useState<Set<string>>(new Set());
  const [itemsPage, setItemsPage] = useState(0);
  const [orphansPage, setOrphansPage] = useState(0);
  const [cleanupConfirmOpen, setCleanupConfirmOpen] = useState(false);

  // Download records pagination
  const [recOffset, setRecOffset] = useState(0);
  const recLimit = 50;

  // Archive Author state
  const [selectedChannel, setSelectedChannel] = useState('');
  const [onlyUnmatched, setOnlyUnmatched] = useState(false);
  const [planBucket, setPlanBucket] = useState('executable');
  const [planOffset, setPlanOffset] = useState(0);
  const [planStale, setPlanStale] = useState(false);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);

  const mediaQuery = useQuery({
    queryKey: ['media-scan', itemsPage, orphansPage],
    queryFn: () =>
      api.get<MediaScanResponse>(mediaScanQuery(itemsPage * MEDIA_PAGE_SIZE, orphansPage * MEDIA_PAGE_SIZE)),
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
    queryFn: () => api.get<{ channels: string[] }>('/api/archive/author-channels'),
    enabled: tab === 'archive',
  });

  const activeJobQuery = useQuery({
    queryKey: ['archive-author-job', selectedChannel],
    queryFn: () =>
      api.get<ArchiveJobResponse>(
        selectedChannel
          ? `/api/archive/author-job?active=1&channel_folder=${encodeURIComponent(selectedChannel)}`
          : '/api/archive/author-job?active=1',
      ),
    enabled: tab === 'archive',
    refetchInterval: (query) => {
      const status = (query.state.data as ArchiveJobResponse | undefined)?.status;
      return status === 'running' || status === 'pending' ? 2500 : 5000;
    },
  });

  const planQuery = useQuery({
    queryKey: ['archive-author-plan', selectedChannel, planBucket, planOffset],
    queryFn: () => api.get<ArchivePlanResponse>(archivePlanQuery(selectedChannel, planBucket, planOffset)),
    enabled: tab === 'archive' && Boolean(selectedChannel) && !planStale,
    retry: false,
  });

  const applyActiveJob = (job: ArchiveJobResponse) => {
    queryClient.setQueryData(['archive-author-job', selectedChannel], job);
    void queryClient.invalidateQueries({ queryKey: ['archive-author-job'] });
  };

  const scanArchiveMutation = useMutation({
    mutationFn: () =>
      api.post<ArchiveJobResponse>('/api/archive/author-scan', { channel_folder: selectedChannel }),
    onSuccess: (job) => {
      notify(t('mediaScanStarted'), 'success');
      setPlanStale(true);
      applyActiveJob(job);
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const resolveArchiveMutation = useMutation({
    mutationFn: () =>
      api.post<ArchiveJobResponse>('/api/archive/author-resolve', {
        channel_folder: selectedChannel,
        scope: onlyUnmatched ? 'unresolved' : 'all',
      }),
    onSuccess: (job) => {
      notify(t('mediaResolvedAuthors'), 'success');
      setPlanStale(true);
      applyActiveJob(job);
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const executeArchiveMutation = useMutation({
    mutationFn: () =>
      api.post<ArchiveJobResponse>('/api/archive/author-reorganize', {
        channel_folder: selectedChannel,
        mode: 'all',
      }),
    onSuccess: (job) => {
      setArchiveConfirmOpen(false);
      notify(t('mediaArchiveStarted'), 'success');
      applyActiveJob(job);
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const stopArchiveMutation = useMutation({
    mutationFn: (jobId: string) => api.post<ArchiveJobResponse>('/api/archive/author-job/stop', { job_id: jobId }),
    onSuccess: (job) => {
      notify(t('mediaStopSent'), 'info');
      queryClient.setQueryData(['archive-author-job', selectedChannel], job);
      void queryClient.invalidateQueries({ queryKey: ['archive-author-job'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const retryMutation = useMutation({
    mutationFn: (itemIds: number[]) => api.post<RetryMediaItemsResult>('/api/media/retry', { item_ids: itemIds }),
    onSuccess: (res) => {
          const notice = retryResultNotice(res, (key) => fmt(key));
      notify(notice.message, notice.kind);
      setSelectedItemIds(new Set());
      void queryClient.invalidateQueries({ queryKey: ['media-scan'] });
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const cleanupMutation = useMutation({
    mutationFn: (payload: { item_ids: number[]; file_paths: string[] }) =>
      api.post<MediaCleanupResult>('/api/media/cleanup', payload),
    onSuccess: (res) => {
      setCleanupConfirmOpen(false);
          const summary = mediaCleanupSummary(res, (key) => fmt(key));
      notify(summary.message, summary.kind);
      setSelectedItemIds(new Set());
      setSelectedOrphans(new Set());
      setItemsPage(0);
      setOrphansPage(0);
      void queryClient.invalidateQueries({ queryKey: ['media-scan'] });
      void queryClient.invalidateQueries({ queryKey: ['cleanup-logs'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const clearRecordsMutation = useMutation({
    mutationFn: () => api.delete('/api/download-records'),
    onSuccess: () => {
      notify(t('mediaRecordsCleared'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['download-records'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const itemsData = mediaQuery.data?.transfer_items;
  const orphanData = mediaQuery.data?.orphan_files;
  const allItems = itemsData?.items ?? [];
  const orphans = orphanData?.files ?? [];
  const itemsTotal = itemsData?.total_count ?? 0;
  const orphansTotal = orphanData?.total_count ?? 0;

  const retryableItems = useMemo(() => allItems.filter((it) => it.status === 'failure'), [allItems]);
  const cleanableItems = useMemo(
    () => allItems.filter((it) => it.file_exists === true && mediaItemPaths(it).length > 0),
    [allItems],
  );
  const selectedCleanableIds = useMemo(
    () => Array.from(selectedItemIds).filter((id) => cleanableItems.some((it) => it.item_id === id)),
    [selectedItemIds, cleanableItems],
  );
  const selectedRetryingIds = useMemo(
    () => Array.from(selectedItemIds).filter((id) => retryableItems.some((it) => it.item_id === id)),
    [selectedItemIds, retryableItems],
  );
  const selectedOrphanPaths = useMemo(
    () => Array.from(selectedOrphans).filter((path) => orphans.some((o) => o.path === path)),
    [selectedOrphans, orphans],
  );

  const selectedCleanupCount = selectedCleanableIds.length + selectedOrphanPaths.length;
  const selectedCleanupSize = useMemo(() => {
    const itemSize = cleanableItems
      .filter((it) => selectedCleanableIds.includes(it.item_id))
      .reduce((sum, it) => sum + Number(it.file_size || 0), 0);
    const orphanSize = orphans
      .filter((o) => selectedOrphanPaths.includes(o.path))
      .reduce((sum, o) => sum + Number(o.size || 0), 0);
    return itemSize + orphanSize;
  }, [cleanableItems, selectedCleanableIds, orphans, selectedOrphanPaths]);

  const channels: string[] = channelsQuery.data?.channels ?? [];
  const activeJob = activeJobQuery.data?.id ? activeJobQuery.data : null;
  const jobId = activeJob?.id || '';
  const isJobRunning = activeJob?.status === 'running' || activeJob?.status === 'pending';
  const canStopJob = activeJob?.can_stop === true && activeJob?.status === 'running';
  const planData = planStale ? undefined : planQuery.data;
  const planMoves = planData?.items ?? [];
  const planTotal = planData?.total ?? 0;
  const planSummary = planData?.summary;
  const executableCount = archiveBucketCount(planSummary, 'executable');
  const confirmCount = Number(planSummary?.needs_confirm || 0);
  const moveCount = Number(planSummary?.move || 0);
  const selectedCount = selectedItemIds.size + selectedOrphans.size;
  const activeJobId = activeJob?.id || '';
  const activeJobKind = activeJob?.kind || '';
  const activeJobStatus = activeJob?.status || '';
  const planJobFinished =
    Boolean(activeJobId) &&
    (activeJobStatus === 'success' || activeJobStatus === 'failure' || activeJobStatus === 'stopped');

  useEffect(() => {
    if (!planJobFinished) return;
    if (activeJobKind === 'scan' || activeJobKind === 'resolve') {
      if (activeJobStatus !== 'success') {
        setPlanStale(false);
        return;
      }
      setPlanStale(false);
      queryClient.removeQueries({ queryKey: ['archive-author-plan', selectedChannel] });
      void queryClient.invalidateQueries({ queryKey: ['archive-author-plan', selectedChannel] });
      return;
    }
    // A successful reorganize consumes the plan; never submit the same snapshot twice.
    if (activeJobKind === 'reorganize' && activeJobStatus === 'success') {
      setPlanStale(true);
    }
  }, [planJobFinished, activeJobKind, activeJobStatus, activeJobId, selectedChannel, queryClient]);

  useEffect(() => {
    setSelectedItemIds(new Set());
    setSelectedOrphans(new Set());
  }, [itemsPage, orphansPage]);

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
    setSelectedItemIds(new Set(retryableItems.map((it) => it.item_id)));
  }

  function handleRetrySelected() {
    if (!selectedRetryingIds.length) {
      notify(t('mediaSelectRetry'), 'info');
      return;
    }
    retryMutation.mutate(selectedRetryingIds);
  }

  function handleCleanupSelected() {
    if (!selectedCleanupCount) {
      notify(t('mediaSelectCleanup'), 'warning');
      return;
    }
    setCleanupConfirmOpen(true);
  }

  function confirmCleanup() {
    cleanupMutation.mutate({ item_ids: selectedCleanableIds, file_paths: selectedOrphanPaths });
  }

  function selectChannel(channel: string) {
    setSelectedChannel(channel);
    setPlanBucket('executable');
    setPlanOffset(0);
    setPlanStale(false);
  }

  function selectBucket(nextBucket: string) {
    setPlanBucket(nextBucket);
    setPlanOffset(0);
  }

  function openArchiveConfirm() {
    if (!selectedChannel || !planData || executableCount <= 0 || isJobRunning) {
      notify(t('mediaNoPlan'), 'warning');
      return;
    }
    setArchiveConfirmOpen(true);
  }

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">{t('navMedia')}</h1>
          <p className="text-[12px] text-secondary mt-0.5">
            {t('mediaSubtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            disabled={mediaQuery.isFetching}
            onClick={() => {
              setItemsPage(0);
              setOrphansPage(0);
              void mediaQuery.refetch();
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {t('scanCleanable')}
          </Button>
          <Button
            variant="danger"
            disabled={cleanupMutation.isPending || selectedCleanupCount === 0}
            onClick={handleCleanupSelected}
          >
            <Trash2 className="w-3.5 h-3.5" />
            {t('cleanupSelected')} ({selectedCleanupCount})
          </Button>
          <Button
            variant="primary"
            disabled={retryMutation.isPending || selectedRetryingIds.length === 0}
            onClick={handleRetrySelected}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t('retryFailed')} ({selectedRetryingIds.length})
          </Button>
        </div>
      </div>

      <SegmentedTabs<MediaTab>
        value={tab}
        onChange={(next) => {
          setTab(next);
          if (next === 'records') setRecOffset(0);
        }}
        items={[
          { key: 'media', label: t('tabMediaManage'), badge: mediaQuery.data?.total_count },
          { key: 'records', label: t('tabDownloadRecords') },
          { key: 'archive', label: t('tabPikpakArchive') },
        ]}
      />

      {tab === 'media' && (
        <>
          {/* Metric Strip */}
          <Card className="flex flex-wrap items-center gap-x-7 gap-y-2 py-3">
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-secondary">{t('mediaMetricScannable')}</span>
              <span className="text-[13px] font-semibold text-primary mono">
                {fmt('mediaCountItems', { count: mediaQuery.data?.total_count ?? 0 })}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-secondary">{t('mediaMetricTotalSize')}</span>
              <span className="text-[13px] font-semibold text-accent mono">
                {formatBytes(mediaQuery.data?.total_size ?? 0)}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-secondary">{t('mediaMetricFailedRetry')}</span>
              <span className="text-[13px] font-semibold text-[var(--color-status-danger-text)] mono">
                {fmt('mediaCountItems', { count: retryableItems.length })}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-secondary">{t('mediaMetricRetention')}</span>
              <span className="text-[13px] font-semibold text-secondary mono">
                {fmt('mediaDays', { days: mediaQuery.data?.retention_days ?? 7 })}
              </span>
            </div>
          </Card>

          {mediaQuery.isError && (
            <Card className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-[var(--color-status-danger-text)]">
              <span role="alert">{t('mediaScanFailed')}{(mediaQuery.error as Error).message}</span>
              <Button size="sm" variant="secondary" onClick={() => void mediaQuery.refetch()}>
                {t('mediaRetryScan')}
              </Button>
            </Card>
          )}

          {/* Media Table Card */}
          <Card padded={false} className="overflow-hidden">
            <div className="px-4 py-2.5 border-b border-line flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-primary">
                {fmt('mediaTaskFiles', { shown: allItems.length, total: itemsTotal })}
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={selectAllFailed}
                  disabled={retryableItems.length === 0}
                  className="text-[12px] text-accent hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {fmt('mediaSelectAllFailed', { count: retryableItems.length })}
                </button>
                {selectedItemIds.size > 0 && (
                  <span className="text-[12px] text-secondary">{fmt('mediaSelectedCount', { count: selectedCount })}</span>
                )}
              </div>
            </div>

            {mediaQuery.isLoading ? (
              <div role="status" className="py-12 text-center text-[13px] text-muted">{t('mediaScanning')}</div>
            ) : allItems.length === 0 ? (
              <EmptyState
                title={t('mediaEmptyTitle')}
                description={t('mediaEmptyDesc')}
              />
            ) : (
              <div className="divide-y divide-line-subtle">
                {allItems.map((item) => {
                  const checked = selectedItemIds.has(item.item_id);
                  const failed = item.status === 'failure';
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
                            label={fmt('mediaSelectFile', { name: item.file_name || item.item_id })}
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
                              {t('mediaFailureReason')}{item.error_message}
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
                        {failed && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={retryMutation.isPending}
                            onClick={() => retryMutation.mutate([item.item_id])}
                          >
                            <RotateCcw className="w-3 h-3" />
                            {t('retry')}
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <PageBar
              offset={itemsPage * MEDIA_PAGE_SIZE}
              pageSize={MEDIA_PAGE_SIZE}
              shown={allItems.length}
              total={itemsTotal}
              onPrev={() => setItemsPage((p) => Math.max(0, p - 1))}
              onNext={() => setItemsPage((p) => p + 1)}
            />
          </Card>

          {/* Orphan Files Section */}
          {orphansTotal > 0 && (
            <Card padded={false} className="overflow-hidden">
              <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[14px] font-semibold">
                  {fmt('mediaOrphansTitle', { count: orphansTotal, size: formatBytes(orphanData?.total_size ?? 0) })}
                </h3>
                <div className="flex items-center gap-3">
                  {selectedOrphanPaths.length > 0 && (
                    <span className="text-[12px] text-secondary">{fmt('mediaSelectedCount', { count: selectedOrphanPaths.length })}</span>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setSelectedOrphans(new Set(orphans.map((o) => o.path)))}
                  >
                    {fmt('mediaSelectAllOrphans', { count: orphans.length })}
                  </Button>
                </div>
              </div>
              <div className="space-y-1.5 p-3">
                {orphans.map((o) => (
                  <div key={o.path} className="flex items-center gap-2.5 rounded-[8px] bg-subtle px-3 py-2 text-[12px]">
                    <Checkbox
                      checked={selectedOrphans.has(o.path)}
                      onChange={() => toggleOrphan(o.path)}
                      label={fmt('mediaSelectOrphan', { path: o.path })}
                    />
                    <span className="mono text-primary truncate flex-1" title={o.path}>{o.path}</span>
                    <span className="mono text-muted shrink-0">{formatBytes(o.size)}</span>
                  </div>
                ))}
              </div>
              <PageBar
                offset={orphansPage * MEDIA_PAGE_SIZE}
                pageSize={MEDIA_PAGE_SIZE}
                shown={orphans.length}
                total={orphansTotal}
                onPrev={() => setOrphansPage((p) => Math.max(0, p - 1))}
                onNext={() => setOrphansPage((p) => p + 1)}
              />
            </Card>
          )}

          {/* Cleanup Logs Preview */}
          {(cleanupLogsQuery.data?.logs ?? []).length > 0 && (
            <Card className="space-y-2">
              <div className="text-[13px] font-semibold">{t('mediaCleanupLogs')}</div>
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
          {selectedCount > 0 && (
            <div className="fixed lg:sticky bottom-[64px] lg:bottom-4 inset-x-0 z-30 mx-3 lg:mx-0 rounded-[10px] border border-line bg-surface px-3.5 py-2.5 shadow-lg flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium">{fmt('mediaSelectedCount', { count: selectedCount })}</span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setSelectedItemIds(new Set());
                    setSelectedOrphans(new Set());
                  }}
                >
                  {t('cancel')}
                </Button>
                <Button size="sm" variant="danger" disabled={cleanupMutation.isPending || selectedCleanupCount === 0} onClick={handleCleanupSelected}>
                  {t('cleanupSelected')} ({selectedCleanupCount})
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={retryMutation.isPending || selectedRetryingIds.length === 0}
                  onClick={handleRetrySelected}
                >
                  {fmt('mediaRetryFailedBatch', { count: selectedRetryingIds.length })}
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
              {fmt('mediaRecordsTitle', { total: recordsQuery.data?.total ?? 0 })}
            </span>
            <Button
              size="sm"
              variant="danger"
              disabled={clearRecordsMutation.isPending}
              onClick={() => clearRecordsMutation.mutate()}
            >
              {t('mediaClearRecords')}
            </Button>
          </div>
          {recordsQuery.isLoading ? (
            <div role="status" className="py-10 text-center text-[13px] text-muted">{t('loading')}</div>
          ) : recordsQuery.isError ? (
            <div role="alert" className="flex flex-col items-center gap-3 py-10 px-4 text-center text-[13px] text-[var(--color-status-danger-text)]">
              <span>{t('mediaRecordsLoadError')}{(recordsQuery.error as Error).message}</span>
              <Button size="sm" variant="secondary" onClick={() => void recordsQuery.refetch()}>{t('retry')}</Button>
            </div>
          ) : recordsQuery.data?.records?.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-subtle text-[12px] text-muted">
                    <th className="py-2.5 px-3.5 font-normal">{t('mediaColMessageId')}</th>
                    <th className="py-2.5 px-3 font-normal">{t('mediaColFile')}</th>
                    <th className="py-2.5 px-3 font-normal">{t('mediaColSize')}</th>
                    <th className="py-2.5 px-3 font-normal">{t('mediaColChannel')}</th>
                    <th className="py-2.5 px-3 font-normal">{t('colUpdatedAt')}</th>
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
          ) : (
            <div className="py-10 text-center text-[13px] text-muted">{t('mediaNoRecords')}</div>
          )}
          <PageBar
            offset={recOffset}
            pageSize={recLimit}
            shown={recordsQuery.data?.records?.length ?? 0}
            total={recordsQuery.data?.total ?? 0}
            onPrev={() => setRecOffset((o) => Math.max(0, o - recLimit))}
            onNext={() => setRecOffset((o) => o + recLimit)}
          />
        </Card>
      )}

      {tab === 'archive' && (
        <div className="space-y-4">
          <Card className="space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <Select
                value={selectedChannel}
                onChange={(e) => selectChannel(e.target.value)}
                aria-label={t('mediaSelectChannel')}
                className="w-full sm:w-[280px]"
              >
                <option value="">{t('mediaSelectChannel')}</option>
                {channels.map((channel) => (
                  <option key={channel} value={channel}>
                    {channel}
                  </option>
                ))}
              </Select>
              <label className="inline-flex items-center gap-1.5 text-[12px] text-secondary cursor-pointer">
                <Checkbox checked={onlyUnmatched} onChange={setOnlyUnmatched} label={t('mediaOnlyUnmatched')} />
                {t('mediaOnlyUnmatched')}
              </label>
              <div className="ml-auto flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!selectedChannel || scanArchiveMutation.isPending || isJobRunning}
                  onClick={() => scanArchiveMutation.mutate()}
                >
                  <Scan className="w-3.5 h-3.5" />
                  {t('mediaScanCloud')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!selectedChannel || resolveArchiveMutation.isPending || isJobRunning}
                  onClick={() => resolveArchiveMutation.mutate()}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {t('mediaResolveAuthors')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={
                    !selectedChannel ||
                    executeArchiveMutation.isPending ||
                    isJobRunning ||
                    !planData ||
                    executableCount <= 0
                  }
                  onClick={openArchiveConfirm}
                >
                  {fmt('mediaExecuteMigration', { count: executableCount })}
                </Button>
                {canStopJob && jobId && (
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={stopArchiveMutation.isPending}
                    onClick={() => stopArchiveMutation.mutate(jobId)}
                  >
                    <Square className="w-3 h-3" />
                    {t('mediaStop')}
                  </Button>
                )}
              </div>
            </div>

            {channelsQuery.isError && (
              <div role="alert" className="text-[12px] text-[var(--color-status-danger-text)]">
                {t('mediaChannelsError')}{(channelsQuery.error as Error).message}
              </div>
            )}

            {activeJob && (
              <div className="space-y-2 rounded-[8px] bg-subtle p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <StatusBadge
                      kind={jobStatusKind(activeJob.status)}
                      label={
                        activeJob.status === 'stopped'
                          ? t('mediaJobStopped')
                          : activeJob.phase || activeJob.status || t('mediaArchiveStatus')
                      }
                    />
                    <span className="text-secondary break-words">{activeJob.message || t('statusReady')}</span>
                  </div>
                  <span className="mono text-primary">
                    {activeJob.current} / {activeJob.total} ({activeJob.percent}%)
                  </span>
                </div>
                <ProgressBar percent={activeJob.percent} color="var(--color-status-archive-text)" />
                {activeJob.error && (
                  <div className="text-[12px] text-[var(--color-status-danger-text)]">{activeJob.error}</div>
                )}
              </div>
            )}
          </Card>

          {selectedChannel && (
            <Card padded={false} className="overflow-hidden">
              <div className="px-4 py-3 border-b border-line space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold">{t('mediaPlanPreview')}</span>
                  {planData && (
                    <span className="mono text-[12px] text-muted">{fmt('mediaPlanTotal', { count: archiveTotalCount(planSummary) })}</span>
                  )}
                </div>
                {planData && (
                  <SegmentedTabs<string>
                    value={planBucket}
                    onChange={selectBucket}
                    items={ARCHIVE_BUCKETS.map((bucket) => ({
                      key: bucket.key,
                      label: archiveBucketLabel((key) => fmt(key), bucket.key),
                      badge:
                        bucket.key === '' ? archiveTotalCount(planSummary) : archiveBucketCount(planSummary, bucket.key),
                    }))}
                  />
                )}
              </div>
              {planStale ? (
                <div className="p-6 text-center text-[13px] text-secondary">
                  {activeJobKind === 'reorganize' && activeJobStatus === 'success'
                    ? t('mediaPlanStaleDone')
                    : t('mediaPlanStaleWaiting')}
                </div>
              ) : planQuery.isLoading ? (
                <div role="status" className="py-10 text-center text-[13px] text-muted">{t('mediaPlanLoading')}</div>
              ) : planQuery.isError ? (
                isMissingPlanError(planQuery.error) ? (
                  <EmptyState
                    title={t('mediaNoPlanTitle')}
                    description={t('mediaNoPlanDesc')}
                  />
                ) : (
                  <div role="alert" className="p-4 text-[13px] text-[var(--color-status-danger-text)]">
                    {t('mediaPlanLoadError')}{(planQuery.error as Error).message}
                  </div>
                )
              ) : planMoves.length === 0 ? (
                <EmptyState
                  title={t('mediaNoPlanFilteredTitle')}
                  description={t('mediaNoPlanFilteredDesc')}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-subtle text-[12px] text-muted">
                        <th className="py-2 px-3.5 font-normal">{t('mediaColPostId')}</th>
                        <th className="py-2 px-3 font-normal">{t('mediaColAuthor')}</th>
                        <th className="py-2 px-3 font-normal">{t('mediaColBasis')}</th>
                        <th className="py-2 px-3 font-normal">{t('mediaColPaths')}</th>
                        <th className="py-2 px-3 font-normal">{t('mediaColAction')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {planMoves.map((mv, i) => (
                        <tr key={`${mv.message_id ?? 'row'}-${mv.from_relative}-${i}`} className="border-t border-line-subtle text-[12px]">
                          <td className="py-2 px-3.5 mono text-accent">#{mv.message_id ?? '—'}</td>
                          <td className="py-2 px-3 font-medium">{mv.author || t('mediaUnknownAuthor')}</td>
                          <td className="py-2 px-3 text-secondary">
                            {mv.resolution_method || '—'}
                            {mv.matched_tag ? ` · #${mv.matched_tag}` : ''}
                            {mv.confidence && mv.confidence !== 'none' ? ` (${mv.confidence})` : ''}
                          </td>
                          <td className="py-2 px-3 mono text-secondary break-all">
                            {mv.from_relative || '—'} → {mv.to_relative || '—'}
                          </td>
                          <td className="py-2 px-3">
                            <StatusBadge kind="archive" label={archiveActionLabel((key) => fmt(key), mv.action)} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <PageBar
                offset={planOffset}
                pageSize={ARCHIVE_PAGE_SIZE}
                shown={planMoves.length}
                total={planTotal}
                onPrev={() => setPlanOffset((offset) => Math.max(0, offset - ARCHIVE_PAGE_SIZE))}
                onNext={() => setPlanOffset((offset) => offset + ARCHIVE_PAGE_SIZE)}
              />
            </Card>
          )}
        </div>
      )}

      <Modal
        open={cleanupConfirmOpen}
        title={t('mediaCleanupConfirmTitle')}
        onClose={() => setCleanupConfirmOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCleanupConfirmOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="danger" disabled={cleanupMutation.isPending} onClick={confirmCleanup}>
              {fmt('mediaConfirmCleanup', { count: selectedCleanupCount })}
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-primary leading-6">
          {fmt('mediaCleanupWarning', {
            items: selectedCleanableIds.length,
            orphans: selectedOrphanPaths.length,
            size: formatBytes(selectedCleanupSize),
          })}
        </p>
        <p className="text-[12px] text-secondary leading-5">
          {t('mediaCleanupScopeHint')}
        </p>
      </Modal>

      <Modal
        open={archiveConfirmOpen}
        title={t('mediaArchiveConfirmTitle')}
        onClose={() => setArchiveConfirmOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setArchiveConfirmOpen(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={executeArchiveMutation.isPending || executableCount <= 0 || isJobRunning}
              onClick={() => executeArchiveMutation.mutate()}
            >
              {fmt('mediaConfirmMigration', { count: executableCount })}
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-primary leading-6">
          {fmt('mediaArchiveConfirmSummary', {
            channel: selectedChannel,
            executable: executableCount,
            move: moveCount,
            confirm: confirmCount,
          })}
        </p>
        {confirmCount > 0 && (
          <p className="text-[12px] text-[var(--color-status-warning-text)] leading-5">
            {t('mediaArchiveConfirmHint')}
          </p>
        )}
        <p className="text-[12px] text-secondary leading-5">
          {t('mediaArchiveConfirmNote')}
        </p>
      </Modal>
    </div>
  );
}
