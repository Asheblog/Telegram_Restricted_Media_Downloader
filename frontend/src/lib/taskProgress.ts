import type { TaskItemModel, TaskModel, WatchInlineTaskCounts } from '../api/types';
import type { Lang } from '../contexts/I18nContext';
import { formatBytes, formatSpeed } from './format';

const PHASE_LABELS: Record<string, { zh: string; en: string }> = {
  downloading: { zh: '下载中', en: 'Downloading' },
  uploading: { zh: '上传中', en: 'Uploading' },
  archiving: { zh: '归档中', en: 'Archiving' },
  downloaded: { zh: '待上传', en: 'Downloaded' },
  uploaded: { zh: '已上传', en: 'Uploaded' },
  pending: { zh: '排队中', en: 'Queued' },
  queued: { zh: '排队中', en: 'Queued' },
};

export function phaseLabel(phase: string | undefined, lang: Lang = 'zh'): string {
  const key = String(phase || '').trim().toLowerCase();
  const labels = PHASE_LABELS[key];
  if (!labels) return '';
  return labels[lang];
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function buildByteProgressText(
  currentBytes: number,
  totalBytes: number,
  activePercent: number,
  lang: Lang,
): string {
  if (totalBytes > 0) {
    const sizeText = `${formatBytes(currentBytes)} / ${formatBytes(totalBytes)}`;
    return lang === 'zh'
      ? `${activePercent}% · ${sizeText}`
      : `${activePercent}% · ${sizeText}`;
  }
  if (currentBytes > 0) {
    return formatBytes(currentBytes);
  }
  return '';
}

export interface TaskProgressSummary {
  isActive: boolean;
  isWatchInline: boolean;
  phaseText: string;
  speedBps: number;
  currentBytes: number;
  totalBytes: number;
  activePercent: number;
  barPercent: number;
  hasByteProgress: boolean;
  summaryText: string;
}

export function countRunningOrQueuedWatchTasks(counts: WatchInlineTaskCounts): number {
  return counts.running + counts.pending;
}

export function describeTaskProgress(
  task: TaskModel,
  lang: Lang = 'zh',
): TaskProgressSummary {
  const status = String(task.status || '');
  const isActive = status === 'running' || status === 'pending' || status === 'pausing';
  const isWatchInline = task.execution_mode === 'watch_inline';
  const currentBytes = Number(task.active_progress_current || 0);
  const totalBytes = Number(task.active_progress_total || 0);
  const speedBps = Number(
    task.active_speed_bps ?? (task.download_speed_bps || task.upload_speed_bps || 0),
  );
  const hasByteProgress = isActive && (totalBytes > 0 || currentBytes > 0);
  const computedPercent =
    task.active_progress_percent !== undefined && task.active_progress_percent !== null
      ? Number(task.active_progress_percent)
      : totalBytes > 0
        ? Math.round((currentBytes / totalBytes) * 100)
        : 0;
  const activePercent = clampPercent(computedPercent);

  const phaseText =
    isActive && (isWatchInline || (task.total_items ?? 0) <= 1)
      ? phaseLabel(task.active_phase, lang)
      : '';

  let barPercent: number;
  if (status === 'success' || status === 'skipped') {
    barPercent = 100;
  } else if (hasByteProgress && (isWatchInline || (task.total_items ?? 0) <= 1)) {
    barPercent = activePercent;
  } else {
    barPercent = clampPercent(Number(task.progress_percent ?? 0));
  }

  const parts: string[] = [];
  if (phaseText) parts.push(phaseText);
  if (hasByteProgress) {
    const byteText = buildByteProgressText(currentBytes, totalBytes, activePercent, lang);
    if (byteText) parts.push(byteText);
  }
  if (isActive && speedBps > 0) {
    parts.push(formatSpeed(speedBps));
  }

  return {
    isActive,
    isWatchInline,
    phaseText,
    speedBps,
    currentBytes,
    totalBytes,
    activePercent,
    barPercent,
    hasByteProgress,
    summaryText: parts.join(' · '),
  };
}

export function describeItemProgress(
  item: TaskItemModel,
  lang: Lang = 'zh',
): TaskProgressSummary {
  const running = item.status === 'running';
  const queued = item.status === 'pending';
  const phase = running ? item.phase || 'downloading' : queued ? 'pending' : '';
  const uploading = phase === 'uploading';
  const currentBytes = running ? Number((uploading ? item.upload_current : item.download_current) || 0) : 0;
  const totalBytes = running ? Number((uploading ? item.upload_total : item.download_total) || item.file_size || 0) : 0;
  const speedBps = running ? Number((uploading ? item.upload_speed_bps : item.download_speed_bps) || 0) : 0;
  const activePercent = clampPercent(
    totalBytes > 0 ? Math.round((currentBytes / totalBytes) * 100) : 0,
  );
  const hasByteProgress = totalBytes > 0 || currentBytes > 0;
  const phaseText = phaseLabel(phase, lang);
  const parts: string[] = [];
  if (phaseText) parts.push(phaseText);
  if (hasByteProgress) {
    const byteText = buildByteProgressText(currentBytes, totalBytes, activePercent, lang);
    if (byteText) parts.push(byteText);
  }
  if (speedBps > 0) {
    parts.push(formatSpeed(speedBps));
  }
  return {
    isActive: running || queued,
    isWatchInline: false,
    phaseText,
    speedBps,
    currentBytes,
    totalBytes,
    activePercent,
    barPercent: hasByteProgress
      ? activePercent
      : item.status === 'success' || item.status === 'skipped'
        ? 100
        : 0,
    hasByteProgress,
    summaryText: parts.join(' · '),
  };
}
