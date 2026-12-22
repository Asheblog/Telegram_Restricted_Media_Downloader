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
import { useI18n, useMessage } from '../contexts/I18nContext';

type SettingsGroup = 'general' | 'concurrency' | 'pikpak' | 'filter' | 'security';

const MEDIA_TYPES = ['video', 'photo', 'live_photo', 'audio', 'voice', 'animation', 'document', 'video_note', 'text'];

function getNested(obj: Record<string, unknown>, path: string, fallback: unknown = '') {
  return getSettingValue(obj, path, fallback);
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { t } = useI18n();
  const fmt = useMessage();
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
      notify(t('settingsSaved'), 'success');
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
      notify(t('settingsAccountAdded'), 'success');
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
      notify(t('settingsRemoteVerified'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['pikpak-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const switchAccountMutation = useMutation({
    mutationFn: (remote: string) => api.post('/api/setup/rclone/switch', { remote }),
    onSuccess: () => {
      notify(t('settingsAccountSwitched'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['pikpak-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const removeAccountMutation = useMutation({
    mutationFn: (remote: string) => api.post('/api/setup/rclone/account/remove', { remote }),
    onSuccess: () => {
      notify(t('settingsAccountRemoved'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['pikpak-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e: Error) => notify(e.message, 'error'),
  });

  const exportTableMutation = useMutation({
    mutationFn: (tableType: string) => api.post<{ exported?: boolean; directory?: string }>('/api/tables/export', { table_type: tableType }),
    onSuccess: (res, tt) =>
      notify(
        res.exported
          ? fmt('settingsTableExported', { type: tt, directory: res.directory || t('settingsFormDir') })
          : fmt('settingsTableNoData', { type: tt }),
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
      notify(t('settingsNoChanges'), 'info');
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
      if (!resp.ok) throw new Error(t('settingsBackupExportFailed'));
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
      notify(t('settingsBackupImported'), 'success');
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

  if (settingsQuery.isError && !settingsQuery.data) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">{t('navSettings')}</h1>
          <p className="text-[12px] text-secondary mt-0.5">{t('settingsSubtitle')}</p>
        </div>
        <Card className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-[var(--color-status-danger-text)]">
          <span role="alert">{t('settingsLoadError')}{(settingsQuery.error as Error).message}</span>
          <Button size="sm" variant="secondary" onClick={() => void settingsQuery.refetch()}>{t('retry')}</Button>
        </Card>
      </div>
    );
  }
  if (settingsQuery.isLoading) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-[20px] font-bold leading-7 text-primary">{t('navSettings')}</h1>
          <p className="text-[12px] text-secondary mt-0.5">{t('settingsSubtitle')}</p>
        </div>
        <Card><p role="status" className="py-8 text-center text-[13px] text-muted">{t('settingsLoading')}</p></Card>
      </div>
    );
  }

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
            <div className="text-[12px] font-medium text-primary">{t('settingsSensitiveTitle')}</div>
            <div className="text-[12px] text-muted leading-relaxed">{t('settingsSensitiveDesc')}</div>
            {settingsQuery.data?.build_info && (
              <div className="pt-2 mt-2 border-t border-line-subtle space-y-0.5 text-[11px] text-muted mono">
                <div>{t('settingsBuildInfo')}: {settingsQuery.data.build_info.version}</div>
                <div>{t('settingsBuildCommit')}: {settingsQuery.data.build_info.commit}</div>
                <div>{t('settingsBuildTime')}: {settingsQuery.data.build_info.build_time}</div>
              </div>
            )}
          </div>
        </Card>

        {/* Right Form Stack */}
        <div className="lg:col-span-9 space-y-4 min-w-0">
          {group === 'general' && (
            <Card className="space-y-4">
              <h2 className="text-[15px] font-semibold">{t('settingsPathsTitle')}</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  ['user.save_directory', 'settingSaveDirLabel', 'settingSaveDirHint'],
                  ['user.temp_directory', 'settingTempDirLabel', 'settingTempDirHint'],
                  ['user.session_directory', 'settingSessionDirLabel', 'settingSessionDirHint'],
                ].map(([k, labelKey, hintKey]) => (
                  <div key={k} className="space-y-1.5">
                    <label htmlFor={`setting-${k}`} className="text-[12px] text-secondary">{t(labelKey)}</label>
                    <Input
                      id={`setting-${k}`}
                      className="mono"
                      value={String(getNested(draft, k, ''))}
                      onChange={(e) => updateField(k, e.target.value)}
                    />
                    <div className="text-[11px] text-muted">{t(hintKey)}</div>
                  </div>
                ))}
              </div>

              <div className="space-y-3 pt-2 border-t border-line-subtle">
                {[
                  ['global.upload.delete', 'settingUploadDeleteLabel', 'settingUploadDeleteHint'],
                  ['global.upload.download_upload', 'settingDownloadUploadLabel', 'settingDownloadUploadHint'],
                  ['user.is_shutdown', 'settingShutdownLabel', 'settingShutdownHint'],
                ].map(([path, titleKey, descKey]) => {
                  const checked = Boolean(getNested(draft, path, false));
                  return (
                    <div key={path} className="flex items-center justify-between gap-4">
                      <div id={`setting-label-${path}`}>
                        <div className="text-[13px] font-medium">{t(titleKey)}</div>
                        <div className="text-[12px] text-muted">{t(descKey)}</div>
                      </div>
                      <Toggle
                        checked={checked}
                        onChange={(v) => updateField(path, v)}
                        label={t(titleKey)}
                      />
                    </div>
                  );
                })}
              </div>
            </Card>
          )}

          {group === 'concurrency' && (
            <>
              <Card className="space-y-4">
                <h2 className="text-[15px] font-semibold">{t('settingsConcurrencyTitle')}</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    ['user.max_tasks.download', 'settingMaxDownloadTasks'],
                    ['user.max_tasks.upload', 'settingMaxUploadTasks'],
                    ['user.max_retries.download', 'settingMaxDownloadRetries'],
                    ['user.max_retries.upload', 'settingMaxUploadRetries'],
                    ['global.transfer.download_prefetch_chunks', 'settingDownloadPrefetchChunks'],
                    ['global.transfer.item_stale_timeout_minutes', 'settingStaleTimeout'],
                    ['global.live_watch.comment_delay_minutes', 'settingCommentDelay'],
                    ['global.upload.pending_limit', 'settingPendingLimit'],
                    ['global.target_profiles.pikpak.max_file_size', 'settingPikpakMaxFileSize'],
                  ].map(([path, label]) => (
                    <div key={path} className="space-y-1.5">
                      <label htmlFor={`setting-${path}`} className="text-[12px] text-secondary">{t(label)}</label>
                      <Input
                        id={`setting-${path}`}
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
                <h2 className="text-[15px] font-semibold">{t('settingsDeepLinkTitle')}</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    ['global.deep_link.timeout_seconds', 'settingDeepLinkTimeout'],
                    ['global.deep_link.min_interval_seconds', 'settingDeepLinkInterval'],
                    ['global.deep_link.settle_seconds', 'settingDeepLinkSettle'],
                    ['global.deep_link.max_pages', 'settingDeepLinkMaxPages'],
                  ].map(([path, label]) => (
                    <div key={path} className="space-y-1.5">
                      <label htmlFor={`setting-${path}`} className="text-[12px] text-secondary">{t(label)}</label>
                      <Input
                        id={`setting-${path}`}
                        type="number"
                        className="mono"
                        value={String(getNested(draft, path, 0))}
                        onChange={(e) => updateField(path, Number(e.target.value))}
                      />
                    </div>
                  ))}
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="setting-bot-whitelist" className="text-[12px] text-secondary">{t('settingsBotWhitelistLabel')}</label>
                  <Input
                    id="setting-bot-whitelist"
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
                    {t('settingsPikpakAccountsTitle')}
                    {accountLimit !== undefined && fmt('settingsAccountCount', { current: accounts.length, limit: accountLimit })}
                  </h2>
                </div>
                {rcloneError && <p role="alert" className="text-[13px] text-[var(--color-status-danger-text)]">{rcloneError}</p>}
                {accountsQuery.isPending ? <p role="status" className="text-[13px] text-muted">{t('settingsAccountsLoading')}</p> : accounts.length === 0 ? (
                  <div className="text-[13px] text-muted py-2">{t('settingsNoAccounts')}</div>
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
                            {isActive && <StatusBadge kind="completed" label={t('settingsActiveBadge')} />}
                            {acc.missing && <StatusBadge kind="failed" label={t('settingsMissingBadge')} />}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={testAccountMutation.isPending}
                              onClick={() => testAccountMutation.mutate(acc.remote)}
                            >
                              {t('settingsVerifyEnable')}
                            </Button>
                            {!isActive && (
                              <>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={switchAccountMutation.isPending}
                                  onClick={() => switchAccountMutation.mutate(acc.remote)}
                                >
                                  {t('settingsSwitchActive')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  disabled={removeAccountMutation.isPending}
                                  onClick={() => removeAccountMutation.mutate(acc.remote)}
                                >
                                  {t('delete')}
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
                  <div className="text-[12px] font-medium text-secondary">{t('settingsAddAccountTitle')}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <Input
                      aria-label={t('settingsAccountPlaceholder')}
                      value={newUser}
                      onChange={(e) => setNewUser(e.target.value)}
                      placeholder={t('settingsAccountPlaceholder')}
                    />
                    <Input
                      aria-label={t('settingsPasswordPlaceholder')}
                      type="password"
                      value={newPass}
                      onChange={(e) => setNewPass(e.target.value)}
                      placeholder={t('settingsPasswordPlaceholder')}
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={addAccountMutation.isPending || accountLimit === undefined || accounts.length >= accountLimit}
                      onClick={() => {
                        if (!newUser.trim() || !newPass) {
                          notify(t('settingsAccountRequired'), 'warning');
                          return;
                        }
                        addAccountMutation.mutate({
                          username: newUser.trim(),
                          password: newPass,
                        });
                      }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {t('settingsAddAccount')}
                    </Button>
                  </div>
                </div>
              </Card>

              {/* Archive Policy */}
              <Card className="space-y-4">
                <h2 className="text-[15px] font-semibold">{t('settingsArchiveTitle')}</h2>
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-medium">{t('settingsArchiveEnable')}</div>
                    <div className="text-[12px] text-muted">{t('settingsArchiveEnableDesc')}</div>
                  </div>
                  <Toggle
                    checked={Boolean(getNested(draft, 'global.target_profiles.pikpak.archive.enable', false))}
                    onChange={(v) => updateField('global.target_profiles.pikpak.archive.enable', v)}
                    label={t('settingsArchiveEnable')}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    ['global.target_profiles.pikpak.archive.remote', 'settingArchiveRemote'],
                    ['global.target_profiles.pikpak.archive.root_directory', 'settingArchiveRoot'],
                    ['global.target_profiles.pikpak.archive.poll_interval_seconds', 'settingArchivePollInterval'],
                    ['global.target_profiles.pikpak.archive.poll_seconds', 'settingArchivePollWait'],
                  ].map(([path, label]) => (
                    <div key={path} className="space-y-1.5">
                      <label htmlFor={`setting-${path}`} className="text-[12px] text-secondary">{t(label)}</label>
                      <Input
                        id={`setting-${path}`}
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
              <h2 className="text-[15px] font-semibold">{t('settingsFilterTitle')}</h2>
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-medium">{t('settingsFilterEnabled')}</span>
                <Toggle
                  checked={Boolean(getNested(draft, 'global.message_filter.enabled', false))}
                  onChange={(v) => updateField('global.message_filter.enabled', v)}
                  label={t('settingsFilterEnabled')}
                />
              </div>
              <div>
                <div className="text-[12px] text-secondary mb-2">{t('settingsMediaWhitelist')}</div>
                <div className="flex flex-wrap gap-2">
                  {MEDIA_TYPES.map((mt) => {
                    const on = Boolean(filterMediaTypes[mt] ?? false);
                    return (
                      <button
                        key={mt}
                        type="button"
                        aria-pressed={on}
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
                <span className="text-[13px] font-medium">{t('settingsDateRangeEnabled')}</span>
                <Toggle
                  checked={Boolean(getNested(draft, 'global.message_filter.date_range.enabled', false))}
                  onChange={(v) => updateField('global.message_filter.date_range.enabled', v)}
                  label={t('settingsDateRangeEnabled')}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="setting-filter-start-date" className="text-[12px] text-secondary">{t('settingsStartDate')}</label>
                  <Input
                    id="setting-filter-start-date"
                    value={String(getNested(draft, 'global.message_filter.date_range.start_date', ''))}
                    onChange={(e) => updateField('global.message_filter.date_range.start_date', e.target.value)}
                    placeholder="YYYY-MM-DD"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="setting-filter-end-date" className="text-[12px] text-secondary">{t('settingsEndDate')}</label>
                  <Input
                    id="setting-filter-end-date"
                    value={String(getNested(draft, 'global.message_filter.date_range.end_date', ''))}
                    onChange={(e) => updateField('global.message_filter.date_range.end_date', e.target.value)}
                    placeholder="YYYY-MM-DD"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-line-subtle">
                <span className="text-[13px] font-medium">{t('settingsKeywordEnabled')}</span>
                <Toggle
                  checked={Boolean(getNested(draft, 'global.message_filter.keywords.enabled', false))}
                  onChange={(v) => updateField('global.message_filter.keywords.enabled', v)}
                  label={t('settingsKeywordEnabled')}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="setting-filter-keywords" className="text-[12px] text-secondary">{t('settingsKeywordLabel')}</label>
                <Textarea
                  id="setting-filter-keywords"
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
                  placeholder={t('settingsKeywordPlaceholder')}
                />
              </div>
            </Card>
          )}

          {group === 'security' && (
            <>
              <Card className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold">{t('settingsCredentialsTitle')}</h2>
                </div>
                <details className="text-[13px] text-secondary">
                  <summary className="cursor-pointer font-medium">{t('settingsReloginSummary')}</summary>
                  <p className="mt-2">{t('settingsReloginDesc')}</p>
                </details>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label htmlFor="setting-api-id" className="text-[12px] text-secondary">API ID</label>
                    <Input
                      id="setting-api-id"
                      className="mono"
                      value={String(getNested(draft, 'user.api_id', ''))}
                      onChange={(e) => updateField('user.api_id', e.target.value)}
                      placeholder="telegram api_id"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="setting-api-hash" className="text-[12px] text-secondary">API Hash</label>
                    <Input
                      id="setting-api-hash"
                      type="password"
                      className="mono"
                      value={String(getNested(draft, 'user.api_hash', ''))}
                      onChange={(e) => updateField('user.api_hash', e.target.value)}
                      placeholder={apiHashConfigured ? t('settingsSecretConfigured') : t('settingsApiHashPlaceholder')}
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <label htmlFor="setting-bot-token" className="text-[12px] text-secondary">{t('settingsBotTokenLabel')}</label>
                    <Input
                      id="setting-bot-token"
                      type="password"
                      className="mono"
                      value={String(getNested(draft, 'user.bot_token', ''))}
                      onChange={(e) => updateField('user.bot_token', e.target.value)}
                      placeholder={botTokenConfigured ? t('settingsSecretConfigured') : '123456:ABC-DEF...'}
                    />
                  </div>
                </div>
              </Card>

              <Card className="space-y-3">
                <h2 className="text-[15px] font-semibold">{t('settingsBackupTitle')}</h2>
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
                    {t('settingsExportForwardJson')}
                  </Button>
                  <Button variant="secondary" onClick={() => importRef.current?.click()}>
                    <Upload className="w-3.5 h-3.5" />
                    {t('settingsImportForwardJson')}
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
                    {t('settingsExportChannelTable')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={exportTableMutation.isPending}
                    onClick={() => exportTableMutation.mutate('link')}
                  >
                    {t('settingsExportLinkTable')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={exportTableMutation.isPending}
                    onClick={() => exportTableMutation.mutate('count')}
                  >
                    {t('settingsExportCountTable')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={exportTableMutation.isPending}
                    onClick={() => exportTableMutation.mutate('upload')}
                  >
                    {t('settingsExportUploadTable')}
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
                {fmt('settingsDirty', { count: dirtyKeys.size })}
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="secondary" onClick={handleReset}>
                  {t('reset')}
                </Button>
                <Button size="sm" variant="primary" disabled={saveMutation.isPending} onClick={handleSave}>
                  {t('saveSettings')}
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
