import { DICT } from '../contexts/i18nMessages';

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

type Translate = (key: string) => string;
const defaultTranslate: Translate = (key) => DICT[key]?.zh ?? key;

export function retryResultNotice(
  result: RetryMediaItemsResult,
  t: Translate = defaultTranslate,
): { message: string; kind: 'success' | 'warning' | 'info' } {
  const retried = Number(result.retried_items);
  const busy = Number(result.busy_items || 0);
  if (busy > 0) {
    const message = Number.isFinite(retried)
      ? t('mediaRetryBusy').replace('{retried}', String(retried)).replace('{busy}', String(busy))
      : t('mediaRetryTriggeredBusy').replace('{busy}', String(busy));
    return { message, kind: 'warning' };
  }
  if (Number.isFinite(retried)) {
    return { message: t('mediaRetryDone').replace('{retried}', String(retried)), kind: 'success' };
  }
  return { message: t('mediaRetryTriggered'), kind: 'info' };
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

const ARCHIVE_BUCKET_KEYS: Record<string, string> = {
  executable: 'archiveBucketExecutable',
  move: 'archiveBucketMove',
  needs_confirm: 'archiveBucketNeedsConfirm',
  needs_review: 'archiveBucketNeedsReview',
  '': 'filterAll',
};

const ARCHIVE_ACTION_KEYS: Record<string, string> = {
  move: 'archiveActionMove',
  needs_confirm: 'archiveActionNeedsConfirm',
  needs_review: 'archiveActionNeedsReview',
  skip_already: 'archiveActionSkipAlready',
  skip_nested: 'archiveActionSkipNested',
  skip_invalid: 'archiveActionSkipInvalid',
};

export function archiveBucketLabel(
  t: (key: string) => string,
  bucket: string,
): string {
  const key = ARCHIVE_BUCKET_KEYS[bucket];
  return key !== undefined ? t(key) : bucket;
}

export function archiveActionLabel(
  t: (key: string) => string,
  action: string | null | undefined,
): string {
  const key = action ? ARCHIVE_ACTION_KEYS[action] : undefined;
  return key ? t(key) : ARCHIVE_ACTION_LABELS[action || ''] || action || t('archiveActionMove');
}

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

export function mediaCleanupSummary(
  result: MediaCleanupResult,
  t: Translate = defaultTranslate,
): { message: string; kind: 'success' | 'warning' } {
  const failedCount =
    (result.item_result?.failed?.length || 0) + (result.orphan_result?.failed?.length || 0);
  const deleted = String(result.total_deleted_count || 0);
  if (failedCount > 0) {
    return {
      message: t('mediaCleanupPartial').replace('{deleted}', deleted).replace('{failed}', String(failedCount)),
      kind: 'warning',
    };
  }
  return { message: t('mediaCleanupDone').replace('{deleted}', deleted), kind: 'success' };
}

export function mediaItemPaths(item: MediaScanItem): string[] {
  if (Array.isArray(item.paths) && item.paths.length) return item.paths;
  return [item.local_path, item.temp_path].filter((p): p is string => Boolean(p));
}
