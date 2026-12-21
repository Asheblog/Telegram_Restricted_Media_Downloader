import { describe, expect, it } from 'vitest';
import {
  archiveBucketCount,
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
});
