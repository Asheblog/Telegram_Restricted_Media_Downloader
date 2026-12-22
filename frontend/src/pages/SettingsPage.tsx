import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Save,
  Plus,
  CheckCircle2,
  Download,
  Upload,
  FileSpreadsheet,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  SettingsPayload,
  PikPakAccountsResponse,
  PikPakAccountModel,
  RcloneTestResponse,
} from '../api/types';
import {
  Button,
  Card,
  StatusBadge,
  Input,
  Select,
  Textarea,
  Toggle,
  useToast,
} from '../components/ui';
import {
  buildSettingsPatch,
  getSettingValue,
  isSecretConfigured,
  setSettingPath,
} from '../lib/settingsPatch';
import { useI18n } from '../contexts/I18nContext';

type SettingsGroup = 'general' | 'concurrency' | 'pikpak' | 'filter' | 'security';

const MEDIA_TYPES = ['video', 'photo', 'audio', 'voice', 'animation', 'document', 'video_note', 'text'];

function getNested(obj: Record<string, unknown>, path: string, fallback: unknown = '') {
  return getSettingValue(obj, path, fallback);
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { t } = useI18n();
  const importRef = useRef<HTMLInputElement | null>(null);

  const [group, setGroup] = useState<SettingsGroup>('general');
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [dirtyKeys, setDirtyKeys] = useState<Set<string>>(new Set());

  // PikPak account add form
  const [newUser, setNewUser] = useState('');
  const [newPass, setNewPass] = useState('');

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsPayload>('/api/settings'),
  });

  const accountsQuery = useQuery({
    queryKey: ['pikpak-accounts'],
    queryFn: () => api.get<PikPakAccountsResponse>('/api/setup/rclone/accounts'),
    retry: 1,
  });

  const serverSettings = useMemo(
    () => (settingsQuery.data?.settings ?? {}) as Record<string, unknown>,
    [settingsQuery.data],
  );

  useEffect(() => {
    if (settingsQuery.data?.settings) {
      setDraft(JSON.parse(JSON.stringify(settingsQuery.data.settings)));
      setDirtyKeys(new Set());
    }
  }, [settingsQuery.data]);

  const saveMutation = useMutation({
    mutationFn: (delta: Record<string, unknown>) => api.patch<SettingsPayload>('/api/settings', delta),
    onSuccess: () => {
      notify('系统设置已保存', 'success');
      setDirtyKeys(new Set());
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['pikpak-accounts'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const addAccountMutation = useMutation({
    mutationFn: (body: { username: string; password: string }) =>
      api.post('/api/setup/rclone/account', body),
    onSuccess: () => {
      notify('PikPak 账号已添加', 'success');
      setNewUser('');
      setNewPass('');
      void queryClient.invalidateQueries({ queryKey: ['pikpak-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const testAccountMutation = useMutation({
    mutationFn: (remote: string) => api.post<RcloneTestResponse>('/api/setup/rclone/test', { remote }),
    onSuccess: ({ probe }) => {
      if (!probe.ok) {
        notify(probe.message, 'error');
        return;
      }
      notify('Remote 已验证并启用', 'success');
      void queryClient.invalidateQueries({ queryKey: ['pikpak-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const switchAccountMutation = useMutation({
    mutationFn: (remote: string) => api.post('/api/setup/rclone/switch', { remote }),
    onSuccess: () => {
      notify('已切换激活 PikPak 账号', 'success');
      void queryClient.invalidateQueries({ queryKey: ['pikpak-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const removeAccountMutation = useMutation({
    mutationFn: (remote: string) => api.post('/api/setup/rclone/account/remove', { remote }),
    onSuccess: () => {
      notify('PikPak 账号已删除', 'success');
      void queryClient.invalidateQueries({ queryKey: ['pikpak-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const exportTableMutation = useMutation({
    mutationFn: (tableType: string) => api.post<{ exported?: boolean; directory?: string }>('/api/tables/export', { table_type: tableType }),
    onSuccess: (res, tt) =>
      notify(
        res.exported ? `统计表 ${tt} 已导出到 ${res.directory || 'form 目录'}` : `暂无数据可导出（${tt}）`,
        res.exported ? 'success' : 'info',
      ),
    onError: (e: Error) => notify(e.message, 'error'),
  });

  function updateField(path: string, value: unknown) {
    setDraft((prev) => setSettingPath(prev, path, value));
    setDirtyKeys((prev) => new Set(prev).add(path));
  }

  function handleSave() {
    const patch = buildSettingsPatch(draft, dirtyKeys, serverSettings);
    if (Object.keys(patch).length === 0) {
      notify('没有需要保存的修改', 'info');
      return;
    }
    saveMutation.mutate(patch);
  }

  function handleReset() {
    setDraft(JSON.parse(JSON.stringify(serverSettings)));
    setDirtyKeys(new Set());
  }

  async function handleExportForwardWatches() {
    try {
      const resp = await fetch('/api/watches/forward/export', { credentials: 'same-origin' });
      if (!resp.ok) throw new Error('导出监听备份失败');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `forward-watches-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }

  async function handleImportForwardWatches(file: File) {
    try {
      const parsed = JSON.parse(await file.text());
      await api.post('/api/watches/forward/import', parsed);
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
      notify('监听转发备份已导入', 'success');
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }

  const groups: { key: SettingsGroup; label: string }[] = [
    { key: 'general', label: t('groupGeneral') },
    { key: 'concurrency', label: t('groupConcurrency') },
    { key: 'pikpak', label: t('groupPikpak') },
    { key: 'filter', label: t('groupFilter') },
    { key: 'security', label: t('groupSecurity') },
  ];

  const accounts: PikPakAccountModel[] = accountsQuery.data?.accounts ?? [];
  const accountLimit = accountsQuery.data?.limit;
  const rcloneError = accountsQuery.error?.message || accountsQuery.data?.rclone_error;
  const filterMediaTypes =
    (getNested(draft, 'global.message_filter.media_types', {}) as Record<string, boolean>) || {};
  const keywords = (getNested(draft, 'global.message_filter.keywords.words', []) as string[]) || [];
  const apiHashConfigured = isSecretConfigured(serverSettings, 'user.api_hash');
  const botTokenConfigured = isSecretConfigured(serverSettings, 'user.bot_token');

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">{t('navSettings')}</h1>
          <p className="text-[12px] text-secondary mt-0.5">
            {t('settingsSubtitle')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={handleReset} disabled={dirtyKeys.size === 0}>
            {t('resetChanges')}
          </Button>
          <Button
            variant="primary"
            disabled={saveMutation.isPending || dirtyKeys.size === 0}
            onClick={handleSave}
          >
            <Save className="w-3.5 h-3.5" />
            {saveMutation.isPending ? t('saving') : t('saveSettings')}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left Sub-Nav */}
        <Card className="lg:col-span-3 p-2.5 space-y-1">
          <div className="flex lg:flex-col gap-1 overflow-x-auto">
            {groups.map((g) => {
              const active = group === g.key;
              return (
                <button
                  key={g.key}
                  type="button"
                  onClick={() => setGroup(g.key)}
                  className={`h-9 px-3 rounded-[8px] text-left text-[13px] whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-accent-soft text-accent font-medium'
                      : 'text-secondary hover:bg-subtle hover:text-primary'
                  }`}
                >
                  {g.label}
                </button>
              );
            })}
          </div>
          <div className="hidden lg:block mt-3 rounded-[8px] bg-subtle p-3 space-y-1">
            <div className="text-[12px] font-medium text-primary">敏感配置保护</div>
            <div className="text-[12px] text-muted leading-relaxed">
              API Hash / Bot Token 脱敏展示，修改后实时校验生效。
            </div>
          </div>
        </Card>

        {/* Right Form Stack */}
        <div className="lg:col-span-9 space-y-4 min-w-0">
          {group === 'general' && (
            <Card className="space-y-4">
              <h2 className="text-[15px] font-semibold">路径与行为</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  ['user.save_directory', '保存目录', '下载媒体保存路径'],
                  ['user.temp_directory', '缓存临时目录', '下载缓存与 SQLite 目录'],
                  ['user.session_directory', '会话目录', 'Telegram Session 存放目录'],
                ].map(([k, label, hint]) => (
                  <div key={k} className="space-y-1.5">
                    <label className="text-[12px] text-secondary">{label}</label>
                    <Input
                      className="mono"
                      value={String(getNested(draft, k, ''))}
                      onChange={(e) => updateField(k, e.target.value)}
                    />
                    <div className="text-[11px] text-muted">{hint}</div>
                  </div>
                ))}
              </div>

              <div className="space-y-3 pt-2 border-t border-line-subtle">
                {[
                  ['global.upload.delete', '上传完成后删除本地文件', '释放缓存空间，仅保留失败项以便重试'],
                  ['global.upload.download_upload', '受限转发时下载后上传', '目标频道禁止直接转发时自动回退下载再上传'],
                  ['user.is_shutdown', '退出后关机', '全量任务结束后自动关闭宿主机（可选）'],
                ].map(([path, title, desc]) => {
                  const checked = Boolean(getNested(draft, path, false));
                  return (
                    <div key={path} className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-[13px] font-medium">{title}</div>
                        <div className="text-[12px] text-muted">{desc}</div>
                      </div>
                      <Toggle checked={checked} onChange={(v) => updateField(path, v)} />
                    </div>
                  );
                })}
              </div>
            </Card>
          )}

          {group === 'concurrency' && (
            <>
              <Card className="space-y-4">
                <h2 className="text-[15px] font-semibold">并发与超时参数</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    ['user.max_tasks.download', '并发下载上限'],
                    ['user.max_tasks.upload', '并发上传上限'],
                    ['user.max_retries.download', '下载最大重试'],
                    ['user.max_retries.upload', '上传最大重试'],
                    ['global.transfer.item_stale_timeout_minutes', '条目无进展超时（分钟）'],
                    ['global.live_watch.comment_delay_minutes', '评论区默认延迟（分钟）'],
                    ['global.upload.pending_limit', '待上传队列上限'],
                    ['global.target_profiles.pikpak.max_file_size', 'PikPak 单文件上限（字节）'],
                  ].map(([path, label]) => (
                    <div key={path} className="space-y-1.5">
                      <label className="text-[12px] text-secondary">{label}</label>
                      <Input
                        type="number"
                        className="mono"
                        value={String(getNested(draft, path, 0))}
                        onChange={(e) => updateField(path, Number(e.target.value))}
                      />
                    </div>
                  ))}
                </div>
              </Card>

              <Card className="space-y-4">
                <h2 className="text-[15px] font-semibold">深链取片（Deep Link Resolve）</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    ['global.deep_link.timeout_seconds', '取片超时（秒）'],
                    ['global.deep_link.min_interval_seconds', '两次 StartBot 最小间隔（秒）'],
                    ['global.deep_link.settle_seconds', '首条媒体后静默收齐（秒）'],
                    ['global.deep_link.max_pages', '最大翻页次数'],
                  ].map(([path, label]) => (
                    <div key={path} className="space-y-1.5">
                      <label className="text-[12px] text-secondary">{label}</label>
                      <Input
                        type="number"
                        className="mono"
                        value={String(getNested(draft, path, 0))}
                        onChange={(e) => updateField(path, Number(e.target.value))}
                      />
                    </div>
                  ))}
                </div>
                <div className="space-y-1.5">
                  <label className="text-[12px] text-secondary">资源 Bot 白名单（逗号分隔）</label>
                  <Input
                    className="mono"
                    value={((getNested(draft, 'global.deep_link.bot_whitelist', []) as string[]) || []).join(', ')}
                    onChange={(e) =>
                      updateField(
                        'global.deep_link.bot_whitelist',
                        e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      )
                    }
                    placeholder="fmlvipbot, other_bot"
                  />
                </div>
              </Card>
            </>
          )}

          {group === 'pikpak' && (
            <>
              {/* PikPak Accounts Card */}
              <Card className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold">
                    PikPak 绑定账号{accountLimit !== undefined && ('（' + accounts.length + ' / ' + accountLimit + '）')}
                  </h2>
                </div>
                {rcloneError && <p role="alert" className="text-[13px] text-[var(--color-status-danger-text)]">{rcloneError}</p>}
                {accountsQuery.isPending ? <p role="status" className="text-[13px] text-muted">正在读取账号…</p> : accounts.length === 0 ? (
                  <div className="text-[13px] text-muted py-2">尚未绑定 PikPak rclone remote</div>
                ) : (
                  <div className="space-y-2">
                    {accounts.map((acc) => {
                      const isActive = Boolean(acc.active);
                      return (
                        <div
                          key={acc.remote}
                          className={`flex flex-wrap items-center justify-between gap-2 rounded-[8px] px-3 py-2.5 border ${
                            isActive ? 'bg-accent-soft border-focus' : 'bg-subtle border-transparent'
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-2.5">
                            <span className="mono text-[13px] font-medium">{acc.remote}</span>
                            {acc.username && <span className="text-[12px] text-secondary">{acc.username}</span>}
                            {isActive && <StatusBadge kind="completed" label="当前激活" />}
                            {acc.missing && <StatusBadge kind="failed" label="配置缺失" />}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={testAccountMutation.isPending}
                              onClick={() => testAccountMutation.mutate(acc.remote)}
                            >
                              验证并启用
                            </Button>
                            {!isActive && (
                              <>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={switchAccountMutation.isPending}
                                  onClick={() => switchAccountMutation.mutate(acc.remote)}
                                >
                                  切换激活
                                </Button>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  disabled={removeAccountMutation.isPending}
                                  onClick={() => removeAccountMutation.mutate(acc.remote)}
                                >
                                  删除
                                </Button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="pt-3 border-t border-line-subtle space-y-2.5">
                  <div className="text-[12px] font-medium text-secondary">添加新 PikPak 账号</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <Input
                      value={newUser}
                      onChange={(e) => setNewUser(e.target.value)}
                      placeholder="邮箱或手机号"
                    />
                    <Input
                      type="password"
                      value={newPass}
                      onChange={(e) => setNewPass(e.target.value)}
                      placeholder="PikPak 密码"
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={addAccountMutation.isPending || accountLimit === undefined || accounts.length >= accountLimit}
                      onClick={() => {
                        if (!newUser.trim() || !newPass) {
                          notify('请填写账号与密码', 'warning');
                          return;
                        }
                        addAccountMutation.mutate({
                          username: newUser.trim(),
                          password: newPass,
                        });
                      }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      添加账号
                    </Button>
                  </div>
                </div>
              </Card>

              {/* Archive Policy */}
              <Card className="space-y-4">
                <h2 className="text-[15px] font-semibold">PikPak 归档策略</h2>
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-medium">PikPak 按来源频道归档</div>
                    <div className="text-[12px] text-muted">上传完成后通过 rclone 归类到来源频道 / 作者目录</div>
                  </div>
                  <Toggle
                    checked={Boolean(getNested(draft, 'global.target_profiles.pikpak.archive.enable', false))}
                    onChange={(v) => updateField('global.target_profiles.pikpak.archive.enable', v)}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    ['global.target_profiles.pikpak.archive.remote', '归档 Remote'],
                    ['global.target_profiles.pikpak.archive.root_directory', '归档根目录'],
                    ['global.target_profiles.pikpak.archive.poll_interval_seconds', '入库轮询间隔（秒）'],
                    ['global.target_profiles.pikpak.archive.poll_seconds', '最长轮询等待（秒）'],
                  ].map(([path, label]) => (
                    <div key={path} className="space-y-1.5">
                      <label className="text-[12px] text-secondary">{label}</label>
                      <Input
                        className="mono"
                        value={String(getNested(draft, path, ''))}
                        onChange={(e) =>
                          updateField(
                            path,
                            path.endsWith('_seconds') ? Number(e.target.value || 0) : e.target.value,
                          )
                        }
                      />
                    </div>
                  ))}
                </div>
              </Card>
            </>
          )}

          {group === 'filter' && (
            <Card className="space-y-4">
              <h2 className="text-[15px] font-semibold">消息过滤规则</h2>
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-medium">启用消息过滤</span>
                <Toggle
                  checked={Boolean(getNested(draft, 'global.message_filter.enabled', false))}
                  onChange={(v) => updateField('global.message_filter.enabled', v)}
                />
              </div>
              <div>
                <div className="text-[12px] text-secondary mb-2">媒体类型白名单（唯一真源）</div>
                <div className="flex flex-wrap gap-2">
                  {MEDIA_TYPES.map((mt) => {
                    const on = Boolean(filterMediaTypes[mt] ?? false);
                    return (
                      <button
                        key={mt}
                        type="button"
                        onClick={() => updateField(`global.message_filter.media_types.${mt}`, !on)}
                        className={
                          on
                            ? 'px-3 py-1 rounded-full text-[12px] bg-brand text-white mono cursor-pointer'
                            : 'px-3 py-1 rounded-full text-[12px] bg-subtle text-secondary mono cursor-pointer'
                        }
                      >
                        {mt}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-line-subtle">
                <span className="text-[13px] font-medium">启用日期范围过滤</span>
                <Toggle
                  checked={Boolean(getNested(draft, 'global.message_filter.date_range.enabled', false))}
                  onChange={(v) => updateField('global.message_filter.date_range.enabled', v)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[12px] text-secondary">起始日期</label>
                  <Input
                    value={String(getNested(draft, 'global.message_filter.date_range.start_date', ''))}
                    onChange={(e) => updateField('global.message_filter.date_range.start_date', e.target.value)}
                    placeholder="YYYY-MM-DD"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[12px] text-secondary">结束日期</label>
                  <Input
                    value={String(getNested(draft, 'global.message_filter.date_range.end_date', ''))}
                    onChange={(e) => updateField('global.message_filter.date_range.end_date', e.target.value)}
                    placeholder="YYYY-MM-DD"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-line-subtle">
                <span className="text-[13px] font-medium">启用关键词黑名单过滤</span>
                <Toggle
                  checked={Boolean(getNested(draft, 'global.message_filter.keywords.enabled', false))}
                  onChange={(v) => updateField('global.message_filter.keywords.enabled', v)}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[12px] text-secondary">关键词黑名单（逗号或换行分隔）</label>
                <Textarea
                  rows={3}
                  value={keywords.join(', ')}
                  onChange={(e) =>
                    updateField(
                      'global.message_filter.keywords.words',
                      e.target.value
                        .split(/[,\n]/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    )
                  }
                  placeholder="广告, 推广, 抽奖"
                />
              </div>
            </Card>
          )}

          {group === 'security' && (
            <>
              <Card className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold">Telegram 凭证与 Bot Token</h2>
                </div>
                <details className="text-[13px] text-secondary">
                  <summary className="cursor-pointer font-medium">如何重新登录 Telegram</summary>
                  <p className="mt-2">停止服务，备份后移走 sessions 目录中的会话文件，再重启服务并在初始化向导中登录。</p>
                </details>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-[12px] text-secondary">API ID</label>
                    <Input
                      className="mono"
                      value={String(getNested(draft, 'user.api_id', ''))}
                      onChange={(e) => updateField('user.api_id', e.target.value)}
                      placeholder="telegram api_id"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[12px] text-secondary">API Hash</label>
                    <Input
                      type="password"
                      className="mono"
                      value={String(getNested(draft, 'user.api_hash', ''))}
                      onChange={(e) => updateField('user.api_hash', e.target.value)}
                      placeholder={apiHashConfigured ? '已配置（留空保持不变）' : '输入 32 位 API Hash'}
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <label className="text-[12px] text-secondary">Bot Token（可选）</label>
                    <Input
                      type="password"
                      className="mono"
                      value={String(getNested(draft, 'user.bot_token', ''))}
                      onChange={(e) => updateField('user.bot_token', e.target.value)}
                      placeholder={botTokenConfigured ? '已配置（留空保持不变）' : '123456:ABC-DEF...'}
                    />
                  </div>
                </div>
              </Card>

              <Card className="space-y-3">
                <h2 className="text-[15px] font-semibold">备份与报表导出</h2>
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={importRef}
                    type="file"
                    accept="application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImportForwardWatches(f);
                      e.target.value = '';
                    }}
                  />
                  <Button variant="secondary" onClick={() => void handleExportForwardWatches()}>
                    <Download className="w-3.5 h-3.5" />
                    导出监听转发 JSON
                  </Button>
                  <Button variant="secondary" onClick={() => importRef.current?.click()}>
                    <Upload className="w-3.5 h-3.5" />
                    导入监听转发 JSON
                  </Button>
                </div>
                <div className="pt-2 border-t border-line-subtle flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={exportTableMutation.isPending}
                    onClick={() => exportTableMutation.mutate('channel')}
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    导出频道统计表
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={exportTableMutation.isPending}
                    onClick={() => exportTableMutation.mutate('link')}
                  >
                    导出链接统计表
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={exportTableMutation.isPending}
                    onClick={() => exportTableMutation.mutate('count')}
                  >
                    导出计数统计表
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={exportTableMutation.isPending}
                    onClick={() => exportTableMutation.mutate('upload')}
                  >
                    导出上传统计表
                  </Button>
                </div>
              </Card>
            </>
          )}

          {/* Sticky Unsaved Bar */}
          {dirtyKeys.size > 0 && (
            <div className="sticky bottom-[64px] lg:bottom-2 z-20 rounded-[10px] bg-accent-soft border border-focus px-4 py-2.5 flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-accent flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                已修改 {dirtyKeys.size} 项配置（未保存）
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="secondary" onClick={handleReset}>
                  重置
                </Button>
                <Button size="sm" variant="primary" disabled={saveMutation.isPending} onClick={handleSave}>
                  保存设置
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export type { Select };
