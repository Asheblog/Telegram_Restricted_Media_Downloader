import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Plus,
  Download,
  Upload,
  Trash2,
  Pencil,
  Clock,
  Eye,
} from 'lucide-react';
import { api, withTzQuery } from '../api/client';
import type {
  WatchModel,
  WatchEventsResponse,
  WatchDownloadTasksResponse,
  DeferredCaptureModel,
  TaskModel,
} from '../api/types';
import {
  Button,
  Card,
  StatusBadge,
  SegmentedTabs,
  Input,
  Select,
  Textarea,
  Toggle,
  Drawer,
  EmptyState,
  useToast,
} from '../components/ui';
import { formatTime, formatClock } from '../lib/format';

type WatchTab = 'active' | 'download' | 'forward' | 'deferred';

export function WatchesPage() {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<WatchTab>('active');
  const [selectedWatchId, setSelectedWatchId] = useState<string | null>(null);
  const [eventFilter, setEventFilter] = useState<'' | 'success' | 'skipped' | 'failure'>('');
  const [createOpen, setCreateOpen] = useState(false);
  const [editingWatch, setEditingWatch] = useState<WatchModel | null>(null);

  // Form states
  const [formType, setFormType] = useState<'download' | 'forward'>('forward');
  const [sourceLinks, setSourceLinks] = useState('');
  const [targetLink, setTargetLink] = useState('');
  const [includeComment, setIncludeComment] = useState(false);
  const [resolveDeepLink, setResolveDeepLink] = useState(false);
  const [archiveByAuthor, setArchiveByAuthor] = useState(false);
  const [commentDelay, setCommentDelay] = useState('3');

  const watchesQuery = useQuery({
    queryKey: ['watches'],
    queryFn: () => api.get<{ watches: WatchModel[] }>(withTzQuery('/api/watches')),
    refetchInterval: 20000,
  });

  const eventsQuery = useQuery({
    queryKey: ['watch-events', selectedWatchId, eventFilter],
    queryFn: () => {
      const qs = new URLSearchParams({ limit: '40', offset: '0' });
      if (eventFilter) qs.set('status', eventFilter);
      return api.get<WatchEventsResponse>(`/api/watches/${encodeURIComponent(selectedWatchId!)}/events?${qs.toString()}`);
    },
    enabled: Boolean(selectedWatchId),
    refetchInterval: 10000,
  });

  const downloadTasksQuery = useQuery({
    queryKey: ['watch-download-tasks', selectedWatchId],
    queryFn: () =>
      api.get<WatchDownloadTasksResponse>(
        `/api/watches/${encodeURIComponent(selectedWatchId!)}/download-tasks`,
      ),
    enabled: Boolean(selectedWatchId) && tab === 'download',
    refetchInterval: 10000,
  });

  const deferredQuery = useQuery({
    queryKey: ['watch-deferred', selectedWatchId],
    queryFn: () =>
      api.get<{ captures?: DeferredCaptureModel[]; deferred_comments?: DeferredCaptureModel[] }>(
        `/api/watches/${encodeURIComponent(selectedWatchId!)}/deferred-comments`,
      ),
    enabled: Boolean(selectedWatchId) && tab === 'deferred',
    refetchInterval: 15000,
  });

  const createMutation = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      if (body.type === 'forward' && Array.isArray(body._forward_links) && body._forward_links.length > 1) {
        const links = body._forward_links as string[];
        const { _forward_links: _ignored, ...rest } = body;
        let created = 0;
        for (const link of links) {
          await api.post('/api/watches', { ...rest, source_link: link });
          created += 1;
        }
        return { created };
      }
      await api.post('/api/watches', body);
      return { created: 1 };
    },
    onSuccess: () => {
      notify('监听规则已创建', 'success');
      setCreateOpen(false);
      setSourceLinks('');
      setTargetLink('');
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      api.put(`/api/watches/${encodeURIComponent(id)}`, body),
    onSuccess: () => {
      notify('监听规则已更新', 'success');
      setEditingWatch(null);
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/api/watches/${encodeURIComponent(id)}`),
    onSuccess: () => {
      notify('监听已删除', 'success');
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const deferredActionMutation = useMutation({
    mutationFn: ({ watchId, captureId, action }: { watchId: string; captureId: number; action: 'cancel' | 'run-now' | 'retry' }) =>
      api.post(`/api/watches/${encodeURIComponent(watchId)}/deferred-comments/${captureId}/${action}`, {}),
    onSuccess: () => {
      notify('延迟抓取操作已提交', 'success');
      void queryClient.invalidateQueries({ queryKey: ['watch-deferred'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const watches = watchesQuery.data?.watches ?? [];
  const forwardWatches = watches.filter((w) => w.type === 'forward');
  const downloadWatches = watches.filter((w) => w.type === 'download');
  const shownWatches =
    tab === 'download'
      ? downloadWatches
      : tab === 'forward'
        ? forwardWatches
        : watches;
  const selectedWatch = watches.find((w) => w.id === selectedWatchId) ?? null;

  function openEditDrawer(w: WatchModel) {
    setEditingWatch(w);
    setFormType(w.type === 'download' ? 'download' : 'forward');
    setSourceLinks(w.source_link || '');
    setTargetLink(w.target_link || '');
    setIncludeComment(Boolean(w.include_comment));
    setResolveDeepLink(Boolean(w.resolve_deep_link));
    setArchiveByAuthor(Boolean(w.archive_by_author));
    setCommentDelay(String(w.comment_delay_minutes ?? 3));
    setCreateOpen(true);
  }

  function handleSaveWatch() {
    const links = sourceLinks.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!links.length) {
      notify('请输入来源频道链接', 'warning');
      return;
    }
    const parsedDelay = commentDelay.trim() === '' ? null : Number(commentDelay);
    const payload = {
      type: formType,
      source_link: links[0],
      source_links: links,
      target_link: targetLink.trim() || undefined,
      include_comment: includeComment,
      resolve_deep_link: resolveDeepLink,
      archive_by_author: archiveByAuthor,
      comment_delay_minutes: includeComment && parsedDelay !== null && !Number.isNaN(parsedDelay) ? parsedDelay : null,
    };
    if (editingWatch) {
      updateMutation.mutate({ id: editingWatch.id, body: payload });
    } else if (formType === 'forward' && links.length > 1) {
      createMutation.mutate({ ...payload, _forward_links: links });
    } else {
      createMutation.mutate(payload);
    }
  }

  async function handleExportForward() {
    try {
      const resp = await fetch('/api/watches/forward/export', { credentials: 'same-origin' });
      if (!resp.ok) throw new Error('导出失败');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'forward-watches.json';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }

  async function handleImportForward(file: File) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await api.post('/api/watches/forward/import', parsed);
      notify('监听转发备份已导入', 'success');
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">实时监听</h1>
          <p className="text-[12px] text-secondary mt-0.5">
            监听下载与监听转发规则、评论区延迟队列与转发事件流
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportForward(f);
              e.target.value = '';
            }}
          />
          <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
            <Upload className="w-3.5 h-3.5" />
            导入 JSON
          </Button>
          <Button variant="secondary" onClick={() => void handleExportForward()}>
            <Download className="w-3.5 h-3.5" />
            导出 JSON
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setEditingWatch(null);
              setSourceLinks('');
              setTargetLink('');
              setCreateOpen(true);
            }}
          >
            <Plus className="w-4 h-4" />
            新建监听
          </Button>
        </div>
      </div>

      <SegmentedTabs<WatchTab>
        value={tab}
        onChange={setTab}
        items={[
          { key: 'active', label: '活跃监听', badge: watches.length },
          { key: 'download', label: '监听下载', badge: downloadWatches.length },
          { key: 'forward', label: '监听转发', badge: forwardWatches.length },
          { key: 'deferred', label: '评论区延迟队列' },
        ]}
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Left Master Table */}
        <div className="xl:col-span-8 min-w-0">
          <Card padded={false} className="overflow-hidden">
            {shownWatches.length === 0 ? (
              <EmptyState
                title="还没有实时监听规则"
                description="点击右上角「新建监听」配置频道监听转发或监听下载。"
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-subtle text-[12px] text-muted">
                      <th className="py-2.5 px-3.5 font-normal">类型</th>
                      <th className="py-2.5 px-3 font-normal">来源频道</th>
                      <th className="py-2.5 px-3 font-normal">目标</th>
                      <th className="py-2.5 px-3 font-normal">状态</th>
                      <th className="py-2.5 px-3 font-normal">下载统计</th>
                      <th className="py-2.5 px-3.5 font-normal text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownWatches.map((w, idx) => {
                      const selected = w.id === selectedWatchId;
                      return (
                        <tr
                          key={w.id}
                          onClick={() => setSelectedWatchId(w.id)}
                          className={`border-t border-line-subtle cursor-pointer transition-colors ${
                            selected
                              ? 'bg-accent-soft'
                              : idx % 2 === 1
                                ? 'bg-subtle/40 hover:bg-subtle'
                                : 'hover:bg-subtle/70'
                          }`}
                        >
                          <td className="py-2.5 px-3.5 text-[12px] whitespace-nowrap">
                            <span className={w.type === 'forward' ? 'text-accent' : 'text-[var(--color-status-archive-text)]'}>
                              {w.type === 'forward' ? '转发' : '下载'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 max-w-[200px] truncate text-[13px] font-medium text-primary">
                            {w.source_link}
                          </td>
                          <td className="py-2.5 px-3 text-[12px] text-secondary truncate max-w-[150px]">
                            {w.target_link || (w.type === 'download' ? '本地下载' : '—')}
                          </td>
                          <td className="py-2.5 px-3">
                            <StatusBadge status={w.status} />
                          </td>
                          <td className="py-2.5 px-3 mono text-[12px] text-secondary whitespace-nowrap">
                            今日 {w.download_today_count ?? 0} / 共 {w.download_total_count ?? w.download_count ?? 0}
                          </td>
                          <td className="py-2.5 px-3.5" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-end gap-1.5">
                              <Button size="sm" variant="secondary" onClick={() => openEditDrawer(w)}>
                                <Pencil className="w-3 h-3" />
                                编辑
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => deleteMutation.mutate(w.id)}
                                title="删除"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>

        {/* Right Inspector */}
        <div className="xl:col-span-4 min-w-0">
          <Card className="space-y-3 h-full flex flex-col">
            {tab === 'deferred' ? (
              <>
                <div className="flex items-center justify-between">
                  <h2 className="text-[15px] font-semibold flex items-center gap-2">
                    <Clock className="w-4 h-4 text-[var(--color-status-archive-text)]" />
                    评论区延迟抓取队列
                  </h2>
                  {selectedWatchId && (
                    <Button size="sm" variant="ghost" onClick={() => setSelectedWatchId(null)}>
                      取消选择
                    </Button>
                  )}
                </div>
                {!selectedWatchId ? (
                  <div className="py-10 text-center text-[13px] text-muted">
                    请先在左侧点击选择一条监听规则
                  </div>
                ) : (
                  <div className="space-y-2 overflow-y-auto">
                    {(
                      deferredQuery.data?.captures ??
                      deferredQuery.data?.deferred_comments ??
                      []
                    ).length === 0 ? (
                      <div className="py-8 text-center text-[13px] text-muted">
                        该监听暂无延迟抓取队列
                      </div>
                    ) : (
                      (deferredQuery.data?.captures ?? deferredQuery.data?.deferred_comments ?? []).map((cap) => (
                        <div key={cap.id} className="rounded-[8px] bg-subtle p-2.5 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="mono text-[12px] text-accent">
                              #{cap.source_message_id}
                            </span>
                            <StatusBadge status={cap.status} />
                          </div>
                          <div className="text-[12px] text-secondary">
                            计划时间：{formatTime(new Date(cap.due_at * 1000).toISOString())}
                          </div>
                          {cap.error_message && (
                            <div className="text-[12px] text-[var(--color-status-danger-text)]">
                              {cap.error_message}
                            </div>
                          )}
                          <div className="flex gap-1.5 justify-end pt-1">
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() =>
                                deferredActionMutation.mutate({
                                  watchId: cap.watch_id,
                                  captureId: cap.id,
                                  action: 'run-now',
                                })
                              }
                            >
                              立即抓取
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                deferredActionMutation.mutate({
                                  watchId: cap.watch_id,
                                  captureId: cap.id,
                                  action: 'retry',
                                })
                              }
                            >
                              重试
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                deferredActionMutation.mutate({
                                  watchId: cap.watch_id,
                                  captureId: cap.id,
                                  action: 'cancel',
                                })
                              }
                            >
                              取消
                            </Button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </>
            ) : tab === 'download' ? (
              <>
                <h2 className="text-[15px] font-semibold">
                  监听下载任务 {selectedWatch ? `· ${selectedWatch.source_link}` : ''}
                </h2>
                {!selectedWatchId ? (
                  <div className="py-10 text-center text-[13px] text-muted">
                    请在左侧选择一条监听规则查看触发的下载任务
                  </div>
                ) : (
                  <div className="space-y-2 overflow-y-auto">
                    {(downloadTasksQuery.data?.tasks ?? []).length === 0 ? (
                      <div className="py-8 text-center text-[13px] text-muted">暂无关联下载任务</div>
                    ) : (
                      (downloadTasksQuery.data?.tasks ?? []).map((t: TaskModel) => (
                        <div key={t.id} className="rounded-[8px] bg-subtle p-2.5 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="mono text-[12px] text-accent">#{t.id}</span>
                            <StatusBadge status={t.status} />
                          </div>
                          <div className="text-[12px] text-primary truncate">{t.display_file_name || t.source_link}</div>
                          <div className="mono text-[11px] text-muted">
                            {t.completed_items} / {t.total_items} · {formatTime(t.updated_at)}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold truncate">
                    {selectedWatch ? `监听事件流 · ${selectedWatch.source_link}` : '监听事件流'}
                  </h2>
                  <span className="text-[11px] text-[var(--color-status-success-text)] whitespace-nowrap">
                    ● SSE 实时
                  </span>
                </div>
                {!selectedWatchId ? (
                  <div className="py-12 text-center text-[13px] text-muted flex flex-col items-center gap-2">
                    <Eye className="w-6 h-6 opacity-50" />
                    点击左侧任意监听行查看实时转发事件流
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          ['', '全部'],
                          ['success', '成功'],
                          ['skipped', '跳过'],
                          ['failure', '失败'],
                        ] as const
                      ).map(([k, lbl]) => {
                        const count =
                          k === ''
                            ? eventsQuery.data?.total
                            : eventsQuery.data?.status_counts?.[k];
                        return (
                          <button
                            key={k || 'all'}
                            type="button"
                            onClick={() => setEventFilter(k)}
                            className={
                              eventFilter === k
                                ? 'px-2.5 py-1 rounded-full text-[12px] bg-brand text-white cursor-pointer'
                                : 'px-2.5 py-1 rounded-full text-[12px] bg-subtle text-secondary hover:text-primary cursor-pointer'
                            }
                          >
                            {lbl}
                            {count !== undefined ? ` ${count}` : ''}
                          </button>
                        );
                      })}
                    </div>
                    <div className="space-y-2 overflow-y-auto flex-1">
                      {(eventsQuery.data?.events ?? []).length === 0 ? (
                        <div className="py-8 text-center text-[13px] text-muted">暂无事件记录</div>
                      ) : (
                        (eventsQuery.data?.events ?? []).map((ev) => (
                          <div key={ev.id} className="rounded-[8px] bg-subtle p-2.5 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="mono text-[12px] text-accent">
                                #{ev.source_message_id ?? ev.id}
                              </span>
                              <StatusBadge status={ev.status} />
                            </div>
                            <div className="text-[12px] text-secondary break-words">{ev.message}</div>
                            <div className="mono text-[11px] text-muted text-right">
                              {formatClock(ev.created_at)}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </>
                )}
              </>
            )}
          </Card>
        </div>
      </div>

      {/* Create / Edit Drawer */}
      <Drawer
        open={createOpen}
        title={editingWatch ? '编辑监听规则' : '新建实时监听'}
        onClose={() => {
          setCreateOpen(false);
          setEditingWatch(null);
        }}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setCreateOpen(false);
                setEditingWatch(null);
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              disabled={createMutation.isPending || updateMutation.isPending}
              onClick={handleSaveWatch}
            >
              {editingWatch ? '保存修改' : '创建监听'}
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <label className="text-[12px] text-secondary">监听类型</label>
          <Select value={formType} onChange={(e) => setFormType(e.target.value as 'download' | 'forward')}>
            <option value="forward">监听转发（实时转发到 PikPak / 目标频道）</option>
            <option value="download">监听下载（实时下载到本地）</option>
          </Select>
        </div>
        <div className="space-y-1.5">
          <label className="text-[12px] text-secondary">来源频道链接（每行一个）</label>
          <Textarea
            rows={4}
            value={sourceLinks}
            onChange={(e) => setSourceLinks(e.target.value)}
            placeholder="https://t.me/channel_name"
          />
        </div>
        {formType === 'forward' && (
          <div className="space-y-1.5">
            <label className="text-[12px] text-secondary">目标频道链接</label>
            <Input
              value={targetLink}
              onChange={(e) => setTargetLink(e.target.value)}
              placeholder="https://t.me/pikpak_bot"
            />
          </div>
        )}
        <div className="rounded-[8px] border border-line p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px]">包含评论区（延迟抓取）</span>
            <Toggle checked={includeComment} onChange={setIncludeComment} />
          </div>
          {includeComment && (
            <div className="space-y-1">
              <label className="text-[12px] text-secondary">延迟分钟数</label>
              <Input
                type="number"
                min={0}
                max={1440}
                value={commentDelay}
                onChange={(e) => setCommentDelay(e.target.value)}
                className="mono"
              />
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-[13px]">深链取片（StartBot 解析）</span>
            <Toggle checked={resolveDeepLink} onChange={setResolveDeepLink} />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px]">按作者归档</span>
            <Toggle checked={archiveByAuthor} onChange={setArchiveByAuthor} />
          </div>
        </div>
      </Drawer>
    </div>
  );
}
