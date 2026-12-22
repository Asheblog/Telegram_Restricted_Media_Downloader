import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  Download,
  FileArchive,
  RotateCcw,
  RefreshCw,
} from 'lucide-react';
import { api, clientTzOffsetMinutes } from '../api/client';
import type { SystemLogModel } from '../api/types';
import {
  Button,
  Card,
  StatusBadge,
  Input,
  Toggle,
  Drawer,
  Modal,
  EmptyState,
  useToast,
} from '../components/ui';
import { formatTime, safeJsonPretty } from '../lib/format';
import { useI18n, useMessage } from '../contexts/I18nContext';

const PAGE_SIZE = 100;

interface LogRecord extends SystemLogModel {
  can_retry?: boolean;
}

interface LogsPageResponse {
  logs: LogRecord[];
  total: number;
  limit?: number;
  offset?: number;
  retention_days?: number;
}

export function SystemLogsPage({ sseLive }: { sseLive: boolean }) {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { t } = useI18n();
  const fmt = useMessage();

  const [level, setLevel] = useState<string>('');
  const [category, setCategory] = useState<string>('');
  const [onlyToday, setOnlyToday] = useState(false);
  const [autoFollow, setAutoFollow] = useState(true);
  const [selectedLog, setSelectedLog] = useState<LogRecord | null>(null);
  const [diagModalOpen, setDiagModalOpen] = useState(false);
  const [ackSecrets, setAckSecrets] = useState(false);
  const [offset, setOffset] = useState(0);

  const logsQuery = useQuery({
    queryKey: ['system-logs', level, category, onlyToday, offset],
    queryFn: () => {
      const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
      if (level) qs.set('level', level);
      if (category) qs.set('category', category);
      if (onlyToday) qs.set('today', '1');
      qs.set('tz_offset', String(clientTzOffsetMinutes()));
      return api.get<LogsPageResponse>(`/api/system-logs?${qs.toString()}`);
    },
    refetchInterval: autoFollow && !sseLive ? 5000 : false,
  });

  const retryArchiveMutation = useMutation({
    mutationFn: (logId: number) => api.post(`/api/system-logs/${logId}/retry-archive`, {}),
    onSuccess: () => {
      notify(t('logsRetryToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['system-logs'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const logs = logsQuery.data?.logs ?? [];
  const total = logsQuery.data?.total ?? logs.length;
  const rangeStart = total === 0 ? 0 : Math.min(offset + 1, total);
  const rangeEnd = Math.min(offset + PAGE_SIZE, total);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const l of logs) if (l.category) set.add(l.category);
    return Array.from(set);
  }, [logs]);

  async function handleCopyPage() {
    const text = logs
      .map((l) => `[${l.created_at}] [${l.level}] [${l.category}/${l.stage}] ${l.message}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      notify(t('logsCopiedToast'), 'success');
    } catch {
      notify(t('logsCopyFailedToast'), 'warning');
    }
  }

  async function handleDownloadLogs() {
    try {
      const qs = new URLSearchParams();
      if (level) qs.set('level', level);
      if (category) qs.set('category', category);
      if (onlyToday) qs.set('today', '1');
      qs.set('tz_offset', String(clientTzOffsetMinutes()));
      const resp = await fetch(`/api/system-logs/export?${qs.toString()}`, {
        credentials: 'same-origin',
      });
      if (!resp.ok) throw new Error(t('logsExportFailed'));
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `system-logs-${Date.now()}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }

  async function handleExportDiagnostics() {
    try {
      const resp = await fetch('/api/diagnostics/export', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acknowledge_secrets: ackSecrets }),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || t('logsDiagExportFailed'));
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `trmd-diagnostic-${Date.now()}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setDiagModalOpen(false);
      setAckSecrets(false);
      notify(t('logsDiagExported'), 'success');
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">{t('navLogs')}</h1>
          <p className="text-[12px] text-secondary mt-0.5">
            {t('logsSubtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => void handleCopyPage()}>
            <Copy className="w-3.5 h-3.5" />
            {t('logsCopyPage')}
          </Button>
          <Button variant="secondary" onClick={() => void handleDownloadLogs()}>
            <Download className="w-3.5 h-3.5" />
            {t('logsDownload')}
          </Button>
          <Button variant="primary" onClick={() => setDiagModalOpen(true)}>
            <FileArchive className="w-3.5 h-3.5" />
            {t('logsExportDiag')}
          </Button>
        </div>
      </div>

      {/* Filter Bar */}
      <Card className="flex flex-wrap items-center justify-between gap-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ['', t('filterAll')],
              ['info', 'INFO'],
              ['warning', 'WARN'],
              ['error', 'ERROR'],
            ] as const
          ).map(([val, lbl]) => {
            const active = level === val;
            return (
              <button
                key={val || 'all'}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setLevel(val);
                  setOffset(0);
                }}
                className={
                  active
                    ? val === 'error'
                      ? 'px-2.5 py-1 rounded-full text-[12px] font-medium bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-text)] border border-[var(--color-status-danger-text)]/40 cursor-pointer'
                      : 'px-2.5 py-1 rounded-full text-[12px] font-medium bg-brand text-white cursor-pointer'
                    : 'px-2.5 py-1 rounded-full text-[12px] bg-subtle text-secondary hover:text-primary cursor-pointer'
                }
              >
                {lbl}
              </button>
            );
          })}

          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setOffset(0);
            }}
            aria-label={t('logsCategoryLabel')}
            className="h-[28px] px-2 rounded-[6px] bg-surface border border-line text-[12px] text-primary"
          >
            <option value="">{t('logsAllCategories')}</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[12px] text-secondary">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <span>{t('logsTodayOnly')}</span>
            <Toggle
              checked={onlyToday}
              onChange={(next) => {
                setOnlyToday(next);
                setOffset(0);
              }}
              label={t('logsTodayOnly')}
            />
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <span>{t('logsSseFollow')}</span>
            <Toggle checked={autoFollow} onChange={setAutoFollow} label={t('logsSseFollow')} />
          </label>
          <Button size="sm" variant="ghost" onClick={() => void logsQuery.refetch()}>
            <RefreshCw className="w-3 h-3 h-3.5 w-3.5" />
            {t('refresh')}
          </Button>
        </div>
      </Card>

      {/* Log Table */}
      <Card padded={false} className="overflow-hidden">
        {logsQuery.isLoading ? (
          <div role="status" className="py-12 text-center text-[13px] text-muted">{t('logsLoading')}</div>
        ) : logsQuery.isError ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-10 px-4 text-center text-[13px] text-[var(--color-status-danger-text)]">
            <span>{t('logsLoadError')}{(logsQuery.error as Error).message}</span>
            <Button size="sm" variant="secondary" onClick={() => void logsQuery.refetch()}>{t('retry')}</Button>
          </div>
        ) : logs.length === 0 ? (
          <EmptyState title={t('logsEmpty')} />
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-subtle text-[12px] text-muted">
                    <th className="py-2.5 px-3.5 font-normal w-[88px]">{t('logsColTime')}</th>
                    <th className="py-2.5 px-2.5 font-normal w-[76px]">{t('logsColLevel')}</th>
                    <th className="py-2.5 px-2.5 font-normal w-[190px]">{t('logsColCategoryStage')}</th>
                    <th className="py-2.5 px-3 font-normal">{t('logsColMessage')}</th>
                    <th className="py-2.5 px-3.5 font-normal text-right w-[96px]">{t('colActions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((log, idx) => {
                    const lvl = log.level.toUpperCase();
                    const kind =
                      lvl === 'ERROR' ? 'failed' : lvl === 'WARN' || lvl === 'WARNING' ? 'queued' : 'running';
                    return (
                      <tr
                        key={log.id}
                        onClick={() => setSelectedLog(log)}
                        className={`border-t border-line-subtle cursor-pointer ${
                          idx % 2 === 1 ? 'bg-subtle/40' : ''
                        } hover:bg-accent-soft/40`}
                      >
                        <td className="py-2.5 px-3.5 mono text-[12px] text-muted whitespace-nowrap">
                          {formatTime(log.created_at)}
                        </td>
                        <td className="py-2.5 px-2.5">
                          <StatusBadge kind={kind} label={lvl} />
                        </td>
                        <td className="py-2.5 px-2.5 mono text-[12px] text-secondary whitespace-nowrap">
                          {log.category} / {log.stage}
                        </td>
                        <td className="py-2.5 px-3 text-[13px] text-primary break-words">
                          {log.message}
                        </td>
                        <td className="py-2.5 px-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                          {log.can_retry && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={retryArchiveMutation.isPending}
                              onClick={() => retryArchiveMutation.mutate(log.id)}
                            >
                              <RotateCcw className="w-3 h-3" />
                              {t('logsRetryArchive')}
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <div className="lg:hidden divide-y divide-line-subtle">
              {logs.map((log) => {
                const lvl = log.level.toUpperCase();
                const kind =
                  lvl === 'ERROR' ? 'failed' : lvl === 'WARN' || lvl === 'WARNING' ? 'queued' : 'running';
                return (
                  <div
                    key={log.id}
                    onClick={() => setSelectedLog(log)}
                    className="p-3.5 space-y-1.5 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <StatusBadge kind={kind} label={lvl} />
                      <span className="mono text-[11px] text-muted">{formatTime(log.created_at)}</span>
                    </div>
                    <div className="mono text-[11px] text-secondary">
                      {log.category} / {log.stage}
                    </div>
                    <div className="text-[13px] text-primary break-words">{log.message}</div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        <div className="px-4 py-2 border-t border-line text-[12px] text-muted flex flex-wrap items-center justify-between gap-2">
          <span>
            {total === 0 ? t('logsRangeZero') : fmt('logsRange', { start: rangeStart, end: rangeEnd, total })}
          </span>
          <div className="flex flex-wrap items-center gap-3">
            <span className="hidden sm:inline">{t('logsRowHint')}</span>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                disabled={offset <= 0}
                onClick={() => setOffset((current) => Math.max(0, current - PAGE_SIZE))}
              >
                {t('prevPage')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset((current) => current + PAGE_SIZE)}
              >
                {t('nextPage')}
              </Button>
            </div>
          </div>
        </div>
      </Card>

      {/* Log Detail Drawer */}
      <Drawer
        open={selectedLog !== null}
        title={selectedLog ? fmt('logsDetailTitle', { id: selectedLog.id }) : t('logsDetailDefault')}
        subtitle={selectedLog ? `${selectedLog.category} / ${selectedLog.stage}` : undefined}
        onClose={() => setSelectedLog(null)}
        footer={
          selectedLog ? (
            <div className="flex gap-2">
              {selectedLog.can_retry && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    retryArchiveMutation.mutate(selectedLog.id);
                    setSelectedLog(null);
                  }}
                >
                  {t('logsRetryArchive')}
                </Button>
              )}
              <Button variant="secondary" onClick={() => setSelectedLog(null)}>
                {t('close')}
              </Button>
            </div>
          ) : undefined
        }
      >
        {selectedLog && (
          <>
            <div className="space-y-2 text-[13px]">
              <div className="text-secondary">{fmt('logsDetailTime', { time: formatTime(selectedLog.created_at) })}</div>
              <div className="text-secondary">{fmt('logsDetailLevel', { level: selectedLog.level })}</div>
              {selectedLog.trace_id && <div className="mono text-[12px]">Trace: {selectedLog.trace_id}</div>}
              <div className="rounded-[8px] bg-subtle p-3 text-primary whitespace-pre-wrap break-words">
                {selectedLog.message}
              </div>
            </div>
            <div>
              <div className="text-[12px] text-secondary mb-1.5">{t('logsDetailContext')}</div>
              <pre className="mono text-[12px] bg-code text-slate-100 rounded-[8px] p-3 overflow-x-auto whitespace-pre-wrap break-all">
                {safeJsonPretty(selectedLog.details) || '{}'}
              </pre>
            </div>
          </>
        )}
      </Drawer>

      {/* Diagnostics Export Modal */}
      <Modal
        open={diagModalOpen}
        title={t('logsExportDiag')}
        onClose={() => setDiagModalOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDiagModalOpen(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!ackSecrets}
              onClick={() => void handleExportDiagnostics()}
            >
              {t('logsGenerateZip')}
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-secondary leading-relaxed">
          {t('logsDiagDesc')}
        </p>
        <label className="flex items-start gap-2 text-[13px] cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={ackSecrets}
            onChange={(e) => setAckSecrets(e.target.checked)}
            className="mt-1"
          />
          <span>{t('logsAckSecrets')}</span>
        </label>
      </Modal>
    </div>
  );
}

export type { Input };
