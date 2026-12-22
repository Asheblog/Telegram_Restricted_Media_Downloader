import { describe, expect, it } from 'vitest';
import type { TaskItemModel, TaskModel } from '../api/types';
import { describeItemProgress, describeTaskProgress, phaseLabel } from './taskProgress';

function makeTask(overrides: Partial<TaskModel> = {}): TaskModel {
  return {
    id: 1,
    title: '',
    source_link: 'https://t.me/demo/1',
    target_link: 'https://t.me/pikpak_bot',
    target_profile: 'pikpak',
    start_id: null,
    end_id: null,
    include_comment: false,
    resolve_deep_link: false,
    archive_by_author: false,
    archive_title_source: 'auto',
    execution_mode: 'watch_inline',
    watch_id: 'forward:a->b',
    status: 'running',
    total_items: 1,
    completed_items: 0,
    failed_items: 0,
    success_items: 0,
    skipped_items: 0,
    running_items: 1,
    pending_items: 0,
    terminal_items: 0,
    progress_percent: 0,
    display_file_name: 'clip.mp4',
    error_message: '',
    assignment_completed: true,
    created_at: null,
    updated_at: null,
    started_at: null,
    finished_at: null,
    can_pause: true,
    can_resume: false,
    can_retry: false,
    can_delete: true,
    ...overrides,
  };
}

describe('taskProgress helpers', () => {
  it('translates transfer phases for zh and en', () => {
    expect(phaseLabel('downloading', 'zh')).toBe('下载中');
    expect(phaseLabel('uploading', 'en')).toBe('Uploading');
    expect(phaseLabel('archiving', 'zh')).toBe('归档中');
    expect(phaseLabel('pending', 'zh')).toBe('排队中');
    expect(phaseLabel('unknown', 'zh')).toBe('');
  });

  it('builds byte progress, bar percent, and live speed for active watch_inline download/upload', () => {
    const downloading = describeTaskProgress(
      makeTask({
        status: 'running',
        active_phase: 'downloading',
        active_progress_current: 42 * 1024 * 1024,
        active_progress_total: 100 * 1024 * 1024,
        active_progress_percent: 42,
        active_speed_bps: 3 * 1024 * 1024,
      }),
      'zh',
    );
    expect(downloading.isActive).toBe(true);
    expect(downloading.isWatchInline).toBe(true);
    expect(downloading.barPercent).toBe(42);
    expect(downloading.phaseText).toBe('下载中');
    expect(downloading.summaryText).toContain('下载中');
    expect(downloading.summaryText).toContain('42%');
    expect(downloading.summaryText).toContain('3.00 MB/s');

    const uploading = describeTaskProgress(
      makeTask({
        status: 'running',
        active_phase: 'uploading',
        active_progress_current: 500 * 1024 * 1024,
        active_progress_total: 1024 * 1024 * 1024,
        active_progress_percent: 49,
        active_speed_bps: 2048 * 1024,
      }),
      'en',
    );
    expect(uploading.phaseText).toBe('Uploading');
    expect(uploading.barPercent).toBe(49);
    expect(uploading.summaryText).toContain('49%');
    expect(uploading.summaryText).toContain('2.00 MB/s');
  });

  it('marks completed tasks at 100% bar and keeps manual multi-item progress intact', () => {
    const done = describeTaskProgress(
      makeTask({ status: 'success', completed_items: 1, total_items: 1, progress_percent: 100 }),
      'zh',
    );
    expect(done.isActive).toBe(false);
    expect(done.barPercent).toBe(100);
    expect(done.summaryText).toBe('');

    const multi = describeTaskProgress(
      makeTask({
        execution_mode: 'web_queue',
        total_items: 10,
        completed_items: 2,
        progress_percent: 20,
        active_phase: 'downloading',
        active_progress_current: 50,
        active_progress_total: 100,
        active_progress_percent: 50,
        active_speed_bps: 1024,
      }),
      'zh',
    );
    expect(multi.barPercent).toBe(20);
    expect(multi.phaseText).toBe('');
    expect(multi.summaryText).toContain('1.00 KB/s');
  });

  it('does not display a previous phase speed when the active upload speed is zero', () => {
    const info = describeTaskProgress(makeTask({
      active_phase: 'uploading',
      active_progress_current: 0,
      active_progress_total: 1024,
      active_speed_bps: 0,
      download_speed_bps: 1024,
    }), 'zh');

    expect(info.speedBps).toBe(0);
    expect(info.summaryText).toBe('上传中 · 0% · 0 B / 1.00 KB');
  });

  it('does not show progress or stale speed for a queued retry', () => {
    const info = describeItemProgress({
      id: 10,
      task_id: 1,
      status: 'pending',
      phase: 'pending',
      file_size: 1000,
      download_total: 1000,
      download_speed_bps: 1024,
    }, 'zh');

    expect(info.hasByteProgress).toBe(false);
    expect(info.summaryText).toBe('排队中');
  });

  it('describes running transfer item byte progress for task details', () => {
    const item: TaskItemModel = {
      id: 10,
      task_id: 1,
      status: 'running',
      phase: 'uploading',
      file_name: 'clip.mp4',
      file_size: 1000,
      upload_current: 250,
      upload_total: 1000,
      upload_speed_bps: 2048,
    };
    const info = describeItemProgress(item, 'zh');
    expect(info.phaseText).toBe('上传中');
    expect(info.barPercent).toBe(25);
    expect(info.summaryText).toContain('25%');
    expect(info.summaryText).toContain('2.00 KB/s');
  });
});
