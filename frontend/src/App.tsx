import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, withTzQuery } from './api/client';
import type {
  TasksResponse,
  SetupStatusResponse,
  SettingsPayload,
  PikPakAccountsResponse,
} from './api/types';
import { useLiveEvents } from './hooks/useLiveEvents';
import { AppShell, type NavWorkspace } from './components/layout/AppShell';
import { SetupWizard } from './components/setup/SetupWizard';
import { Button } from './components/ui';
import { OverviewPage } from './pages/OverviewPage';
import { TransfersPage } from './pages/TransfersPage';
import { WatchesPage } from './pages/WatchesPage';
import { MediaArchivePage } from './pages/MediaArchivePage';
import { SystemLogsPage } from './pages/SystemLogsPage';
import { SettingsPage } from './pages/SettingsPage';
import { pathFromView, viewFromPath, workspaceForView, type ViewKey } from './lib/routes';
import { getSettingValue } from './lib/settingsPatch';
import { countRunningOrQueuedWatchTasks } from './lib/taskProgress';
import { useI18n } from './contexts/I18nContext';

export function App() {
  const { t } = useI18n();
  const [view, setView] = useState<ViewKey>(() => viewFromPath(window.location.pathname));

  useEffect(() => {
    const onPop = () => setView(viewFromPath(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((next: ViewKey) => {
    setView(next);
    const targetPath = pathFromView(next);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
  }, []);

  const setupQuery = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => api.get<SetupStatusResponse>('/api/setup/status'),
    retry: 1,
  });

  const setup = setupQuery.data;
  const setupReady = setup?.ready === true && !setup.wizard_active;

  const tasksQuery = useQuery({
    queryKey: ['tasks'],
    queryFn: () => api.get<TasksResponse>('/api/tasks'),
    enabled: setupReady,
    refetchInterval: 15000,
  });

  const watchesQuery = useQuery({
    queryKey: ['watches'],
    queryFn: () => api.get<{ watches: unknown[] }>(withTzQuery('/api/watches')),
    enabled: setupReady,
    refetchInterval: 25000,
  });

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsPayload>('/api/settings'),
    enabled: setupReady,
  });

  const accountsQuery = useQuery({
    queryKey: ['pikpak-accounts'],
    queryFn: () => api.get<PikPakAccountsResponse>('/api/setup/rclone/accounts'),
    enabled: setupReady,
    retry: 1,
  });

  const { status: sseStatus, version: sseVersion } = useLiveEvents(setupReady);

  const version =
    (settingsQuery.data?.version ? String(settingsQuery.data.version) : '') ||
    (settingsQuery.data?.schema?.app_version ? String(settingsQuery.data.schema.app_version) : '') ||
    sseVersion ||
    '0.2.279';

  const settingsData = (settingsQuery.data?.settings ?? {}) as Record<string, unknown>;
  const activeRemote =
    accountsQuery.data?.active ||
    String(getSettingValue(settingsData, 'global.target_profiles.pikpak.archive.remote', '') || '') ||
    undefined;

  async function handleLogout() {
    try {
      await api.post('/api/auth/logout', {});
    } catch {
      // ignore logout errors
    }
    window.location.href = '/';
  }

  if (!setup) {
    return (
      <main className="min-h-screen grid place-content-center gap-3 px-4 bg-canvas text-secondary">
        {setupQuery.isError ? (
          <>
            <p role="alert">{t('setupLoadError')}{setupQuery.error.message}</p>
            <Button variant="secondary" onClick={() => void setupQuery.refetch()}>{t('retry')}</Button>
          </>
        ) : <p role="status">{t('setupLoading')}</p>}
      </main>
    );
  }
  if (!setupReady) return <SetupWizard status={setup} />;

  const workspace: NavWorkspace = workspaceForView(view);
  const stats = tasksQuery.data?.task_stats;
  const watchStats = tasksQuery.data?.watch_inline_stats;

  return (
    <AppShell
      workspace={workspace}
      onNavigate={navigate}
      version={version}
      sseStatus={sseStatus}
      activeRemote={activeRemote}
      counts={{
        activeTasks: (stats?.running_tasks ?? 0) + (stats?.pending_tasks ?? 0)
          + (watchStats ? countRunningOrQueuedWatchTasks(watchStats) : 0),
        watches: watchesQuery.data?.watches?.length ?? 0,
        failedItems: stats?.failed_items ?? 0,
      }}
      onLogout={() => void handleLogout()}
    >
      {view === 'overview' && <OverviewPage onNavigate={navigate} />}
      {(view === 'transfers' || view === 'downloads-uploads') && (
        <TransfersPage key={view} initialTab={view === 'downloads-uploads' ? 'channel-download' : 'tasks'} />
      )}
      {view === 'watches' && <WatchesPage sseLive={sseStatus === 'live'} />}
      {(view === 'media' || view === 'records' || view === 'archive-organize') && (
        <MediaArchivePage
          key={view}
          initialTab={view === 'records' ? 'records' : view === 'archive-organize' ? 'archive' : 'media'}
        />
      )}
      {(view === 'statistics' || view === 'profile') && (
        <OverviewPage onNavigate={navigate} />
      )}
      {view === 'system-logs' && <SystemLogsPage sseLive={sseStatus === 'live'} />}
      {view === 'settings' && <SettingsPage />}
    </AppShell>
  );
}
