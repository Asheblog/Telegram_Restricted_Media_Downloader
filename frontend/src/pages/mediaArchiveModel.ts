export interface MediaScanItem {
  item_id: number;
  task_id: number;
  file_name?: string;
  file_size?: number;
  local_path?: string;
  temp_path?: string;
  paths?: string[];
  status?: string;
  error_message?: string;
  source_link?: string;
  target_link?: string;
  file_exists?: boolean;
  ghost?: boolean;
}

export interface MediaScanOrphan {
  path: string;
  size: number;
  mtime?: number;
}

export interface MediaScanResponse {
  transfer_items: {
    items: MediaScanItem[];
    total_count: number;
    total_size: number;
  };
  orphan_files: {
    files: MediaScanOrphan[];
    total_count: number;
    total_size: number;
  };
  total_count: number;
  total_size: number;
  retention_days: number;
}

export interface MediaCleanupResult {
  total_deleted_count: number;
  total_deleted_size: number;
  item_result?: { failed?: Array<{ item_id?: number; file_path?: string; error?: string }> } | null;
  orphan_result?: { failed?: Array<{ path?: string; error?: string }> } | null;
}

export interface RetryMediaItemsResult {
  retried_items?: number;
  busy_items?: number;
  task_ids?: number[];
}

export function retryResultNotice(result: RetryMediaItemsResult): { message: string; kind: 'success' | 'warning' | 'info' } {
  const retried = Number(result.retried_items);
  const busy = Number(result.busy_items || 0);
  if (busy > 0) {
    const prefix = Number.isFinite(retried) ? `已重试 ${retried} 个失败项` : '已触发失败项重试';
    return { message: `${prefix}，另有 ${busy} 项任务正在运行被跳过`, kind: 'warning' };
  }
  if (Number.isFinite(retried)) return { message: `已重试 ${retried} 个失败项`, kind: 'success' };
  return { message: '已触发失败项重试', kind: 'info' };
}

export function isMissingPlanError(error: unknown): boolean {
  return String((error as Error | undefined)?.message || error || '').toLowerCase().includes('plan not found');
}

export interface ArchiveMoveItem {
  message_id: number | null;
  from_relative: string;
  to_relative: string;
  author: string;
  action: string;
  confidence?: string;
  resolution_method?: string;
  matched_tag?: string;
  preview?: string;
}

export interface ArchivePlanResponse {
  job_id: string | null;
  channel_folder: string;
  summary: Record<string, number>;
  items: ArchiveMoveItem[];
  total: number;
  offset: number;
  limit: number;
  bucket: string | null;
}

export interface ArchiveJobResponse {
  id: string | null;
  kind?: string;
  channel_folder?: string;
  status: string | null;
  phase?: string;
  current: number;
  total: number;
  percent: number;
  message: string;
  error: string | null;
  can_stop?: boolean;
  result?: Record<string, unknown> | null;
}

export interface ArchiveChannelOption {
  channel_folder: string;
}

export const MEDIA_PAGE_SIZE = 50;
export const ARCHIVE_PAGE_SIZE = 50;

export const ARCHIVE_BUCKETS = [
  { key: 'executable', label: '可执行' },
  { key: 'move', label: '自动迁移' },
  { key: 'needs_confirm', label: '需确认' },
  { key: 'needs_review', label: '需复核' },
  { key: '', label: '全部' },
] as const;

export const ARCHIVE_ACTION_LABELS: Record<string, string> = {
  move: '迁移',
  needs_confirm: '需确认',
  needs_review: '需复核',
  skip_already: '已就位',
  skip_nested: '已嵌套',
  skip_invalid: '无效',
};

export function archiveBucketCount(summary: Record<string, number> | undefined, bucket: string): number {
  const data = summary || {};
  if (bucket === 'executable') return Number(data.executable ?? Number(data.move || 0) + Number(data.needs_confirm || 0));
  return Number(data[bucket] || 0);
}

export function mediaScanQuery(itemsOffset: number, orphansOffset: number): string {
  const qs = new URLSearchParams({
    items_limit: String(MEDIA_PAGE_SIZE),
    items_offset: String(itemsOffset),
    orphans_limit: String(MEDIA_PAGE_SIZE),
    orphans_offset: String(orphansOffset),
  });
  return `/api/media/scan?${qs.toString()}`;
}

export function archivePlanQuery(
  channelFolder: string,
  bucket: string,
  offset: number,
  limit = ARCHIVE_PAGE_SIZE,
): string {
  const qs = new URLSearchParams({
    channel_folder: channelFolder,
    bucket,
    offset: String(offset),
    limit: String(limit),
  });
  return `/api/archive/author-plan-moves?${qs.toString()}`;
}

export function mediaCleanupSummary(result: MediaCleanupResult): { message: string; kind: 'success' | 'warning' } {
  const failedCount =
    (result.item_result?.failed?.length || 0) + (result.orphan_result?.failed?.length || 0);
  if (failedCount > 0) {
    return {
      message: `已清理 ${result.total_deleted_count || 0} 项，但有 ${failedCount} 项清理失败，请查看服务日志`,
      kind: 'warning',
    };
  }
  return { message: `已清理 ${result.total_deleted_count || 0} 项`, kind: 'success' };
}

export function mediaItemPaths(item: MediaScanItem): string[] {
  if (Array.isArray(item.paths) && item.paths.length) return item.paths;
  return [item.local_path, item.temp_path].filter((p): p is string => Boolean(p));
}
