import { describe, expect, it } from 'vitest';
import {
  archiveBucketCount,
  archiveActionLabel,
  archiveBucketLabel,
  archivePlanQuery,
  mediaCleanupSummary,
  retryResultNotice,
  isMissingPlanError,
  mediaScanQuery,
} from './mediaArchiveModel';

describe('media archive model', () => {
  it('builds scan URLs with both independent page offsets and limits', () => {
    const url = new URL(mediaScanQuery(100, 50), 'http://localhost');
    expect(url.pathname).toBe('/api/media/scan');
    expect(url.searchParams.get('items_limit')).toBe('50');
    expect(url.searchParams.get('items_offset')).toBe('100');
    expect(url.searchParams.get('orphans_limit')).toBe('50');
    expect(url.searchParams.get('orphans_offset')).toBe('50');
  });

  it('requests archive moves by channel, bucket and page', () => {
    const url = new URL(archivePlanQuery('频道 A', 'needs_confirm', 50), 'http://localhost');
    expect(url.pathname).toBe('/api/archive/author-plan-moves');
    expect(url.searchParams.get('channel_folder')).toBe('频道 A');
    expect(url.searchParams.get('bucket')).toBe('needs_confirm');
    expect(url.searchParams.get('offset')).toBe('50');
    expect(url.searchParams.get('limit')).toBe('50');
  });

  it('derives executable count from real summary fields', () => {
    expect(archiveBucketCount({ executable: 3, move: 2, needs_confirm: 1 }, 'executable')).toBe(3);
    expect(archiveBucketCount({ move: 2, needs_confirm: 1 }, 'executable')).toBe(3);
    expect(archiveBucketCount({ needs_review: 4 }, 'needs_review')).toBe(4);
  });

  it('reports partial cleanup failure instead of unconditional success', () => {
    const summary = mediaCleanupSummary({
      total_deleted_count: 1,
      total_deleted_size: 1024,
      orphan_result: { failed: [{ path: '/a', error: 'permission denied' }] },
    });
    expect(summary.kind).toBe('warning');
    expect(summary.message).toContain('1');
    expect(summary.message).toContain('失败');
  });

  it('warns when retry skips items whose tasks are busy', () => {
    expect(retryResultNotice({ retried_items: 1, busy_items: 2 })).toEqual({
      message: '已重试 1 个失败项，另有 2 项任务正在运行被跳过',
      kind: 'warning',
    });
    expect(retryResultNotice({ retried_items: 2 })).toEqual({
      message: '已重试 2 个失败项',
      kind: 'success',
    });
  });

  it('recognizes a missing archive plan error', () => {
    expect(isMissingPlanError(new Error('plan not found'))).toBe(true);
    expect(isMissingPlanError(new Error('permission denied'))).toBe(false);
  });

  it('localizes archive buckets and actions from i18n keys', () => {
    const en: Record<string, string> = {
      archiveBucketExecutable: 'Executable',
      archiveBucketMove: 'Auto Move',
      archiveBucketNeedsConfirm: 'Needs Confirmation',
      archiveBucketNeedsReview: 'Needs Review',
      filterAll: 'All',
      archiveActionMove: 'Move',
      archiveActionNeedsConfirm: 'Needs Confirmation',
      archiveActionSkipAlready: 'In Place',
    };
    const t = (key: string) => en[key] ?? key;
    expect(archiveBucketLabel(t, 'executable')).toBe('Executable');
    expect(archiveBucketLabel(t, 'move')).toBe('Auto Move');
    expect(archiveBucketLabel(t, 'needs_confirm')).toBe('Needs Confirmation');
    expect(archiveBucketLabel(t, 'needs_review')).toBe('Needs Review');
    expect(archiveBucketLabel(t, '')).toBe('All');
    expect(archiveActionLabel(t, 'move')).toBe('Move');
    expect(archiveActionLabel(t, 'needs_confirm')).toBe('Needs Confirmation');
    expect(archiveActionLabel(t, 'skip_already')).toBe('In Place');
  });

  it('formats cleanup and retry notices in English when translations are supplied', () => {
    const t = (key: string) => ({
      mediaRetryBusy: 'Retried {retried} failed item(s); skipped {busy} because their task is running',
      mediaRetryDone: 'Retried {retried} failed item(s)',
      mediaRetryTriggered: 'Failed-item retry triggered',
      mediaCleanupPartial: 'Cleaned {deleted} item(s), but {failed} failed; check the service logs',
      mediaCleanupDone: 'Cleaned {deleted} item(s)',
    }[key] ?? key);
    expect(retryResultNotice({ retried_items: 1, busy_items: 2 }, t)).toEqual({
      message: 'Retried 1 failed item(s); skipped 2 because their task is running',
      kind: 'warning',
    });
    expect(retryResultNotice({ retried_items: 2 }, t)).toEqual({
      message: 'Retried 2 failed item(s)',
      kind: 'success',
    });
    expect(retryResultNotice({}, t)).toEqual({
      message: 'Failed-item retry triggered',
      kind: 'info',
    });
    expect(mediaCleanupSummary({ total_deleted_count: 3, total_deleted_size: 10, orphan_result: { failed: [{ path: '/x' }] } }, t)).toEqual({
      message: 'Cleaned 3 item(s), but 1 failed; check the service logs',
      kind: 'warning',
    });
    expect(mediaCleanupSummary({ total_deleted_count: 4, total_deleted_size: 10 }, t)).toEqual({
      message: 'Cleaned 4 item(s)',
      kind: 'success',
    });
  });
});
