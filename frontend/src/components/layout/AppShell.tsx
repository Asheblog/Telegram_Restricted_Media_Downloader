import { useEffect, useId, useState, type ReactNode } from 'react';
import {
  LayoutDashboard,
  ArrowLeftRight,
  Eye,
  FolderArchive,
  FileText,
  Settings,
  LogOut,
  Sun,
  Moon,
  ChevronLeft,
  MoreHorizontal,
  Languages,
  Radio,
} from 'lucide-react';
import clsx from 'clsx';
import { useI18n } from '../../contexts/I18nContext';
import { useTheme } from '../../contexts/ThemeContext';
import type { SseStatus } from '../../hooks/useLiveEvents';
import type { ViewKey } from '../../lib/routes';

export type NavWorkspace =
  | 'overview'
  | 'transfers'
  | 'watches'
  | 'media-archive'
  | 'logs'
  | 'settings';

interface AppShellProps {
  workspace: NavWorkspace;
  onNavigate: (view: ViewKey) => void;
  version: string;
  sseStatus: SseStatus;
  activeRemote?: string;
  counts: {
    activeTasks?: number;
    watches?: number;
    failedItems?: number;
  };
  onLogout: () => void;
  children: ReactNode;
}

const SIDEBAR_STORAGE_KEY = 'trmd_sidebar_collapsed';

function readInitialCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function AppShell({
  workspace,
  onNavigate,
  version,
  sseStatus,
  activeRemote,
  counts,
  onLogout,
  children,
}: AppShellProps) {
  const { theme, toggleTheme } = useTheme();
  const { lang, toggleLang, t } = useI18n();
  const [collapsed, setCollapsed] = useState(readInitialCollapsed);
  const [moreOpen, setMoreOpen] = useState(false);
  const sidebarId = useId();
  const moreId = useId();
  const toggleLabel = t(collapsed ? 'sidebarExpand' : 'sidebarCollapse');

  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen]);

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // The sidebar still works when storage is disabled.
    }
  }

  const navItems: { key: NavWorkspace; view: ViewKey; label: string; icon: typeof LayoutDashboard; badge?: number; danger?: boolean }[] = [
    { key: 'overview', view: 'overview', label: t('navOverview'), icon: LayoutDashboard },
    { key: 'transfers', view: 'transfers', label: t('navTransfers'), icon: ArrowLeftRight, badge: counts.activeTasks },
    { key: 'watches', view: 'watches', label: t('navWatches'), icon: Eye, badge: counts.watches },
    {
      key: 'media-archive',
      view: 'media',
      label: t('navMedia'),
      icon: FolderArchive,
      badge: counts.failedItems,
      danger: (counts.failedItems || 0) > 0,
    },
    { key: 'logs', view: 'system-logs', label: t('navLogs'), icon: FileText },
    { key: 'settings', view: 'settings', label: t('navSettings'), icon: Settings },
  ];

  const sseLabel =
    sseStatus === 'live'
      ? t('sseLive')
      : sseStatus === 'paused'
        ? t('ssePaused')
        : sseStatus === 'reconnecting'
          ? t('sseConnecting')
          : t('sseOffline');

  const sseDotClass = clsx(
    'w-[7px] h-[7px] rounded-full shrink-0',
    sseStatus === 'live'
      ? 'bg-[var(--color-status-success-text)]'
      : sseStatus === 'reconnecting'
        ? 'bg-[var(--color-status-warning-text)]'
        : 'bg-muted',
  );

  const remoteLabel = activeRemote ? `PikPak · ${activeRemote}` : t('selfHostedConsole');
  const themeLabel = t(theme === 'dark' ? 'themeDark' : 'themeLight');
  const ThemeIcon = theme === 'dark' ? Moon : Sun;
  const languageName = lang === 'zh' ? '中文' : 'EN';
  const languageAction = t('switchLanguage');
  const utilityClass = clsx(
    'inline-flex items-center justify-center gap-1.5 whitespace-nowrap motion-safe:transition-colors cursor-pointer text-[13px]',
    collapsed ? 'size-10 rounded-[9px]' : 'h-9 rounded-[8px]',
  );
  const utilitySurfaceClass = 'border border-line bg-surface hover:bg-subtle text-secondary hover:text-primary';
  const utilityIconClass = 'size-4';

  return (
    <div className="min-h-screen flex bg-canvas text-primary">
      {/* Desktop Sidebar */}
      <aside
        className={clsx(
          'hidden lg:flex flex-col shrink-0 h-screen sticky top-0 bg-sidebar border-r border-line motion-safe:transition-[width,padding] motion-safe:duration-200',
          collapsed ? 'w-[68px] p-2.5' : 'w-[240px] px-3.5 py-5',
        )}
      >
        {/* Edge-mounted sidebar collapse handle */}
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={toggleLabel}
          aria-controls={sidebarId}
          aria-expanded={!collapsed}
          title={toggleLabel}
          className="absolute right-0 translate-x-1/2 top-[26px] z-20 size-[24px] rounded-full border border-line bg-surface shadow-sm flex items-center justify-center text-secondary hover:text-primary hover:border-focus hover:bg-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus motion-safe:transition-colors cursor-pointer"
        >
          <ChevronLeft
            aria-hidden="true"
            className={clsx('size-[14px] motion-safe:transition-transform motion-safe:duration-200', collapsed && 'rotate-180')}
          />
        </button>

        <div id={sidebarId} className="flex flex-1 min-h-0 flex-col overflow-x-hidden overflow-y-auto overscroll-contain">
          {/* Brand */}
          <div className={clsx('flex items-center gap-3 pb-5 pt-1', collapsed ? 'justify-center px-0' : 'px-1.5')}>
            <div className="w-9 h-9 rounded-[9px] bg-brand text-white flex items-center justify-center font-bold text-[16px] shrink-0">
              T
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <div className="text-[15px] font-semibold leading-tight truncate">{t('appTitle')}</div>
                <div className="mono text-[12px] text-muted mt-0.5">v{version}</div>
              </div>
            )}
          </div>

          {!collapsed && (
            <div className="px-3 pt-2 pb-2 text-[12px] font-medium text-muted tracking-wide">
              {t('workspaceGroup')}
            </div>
          )}

          <nav className="flex flex-col gap-2 flex-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = item.key === workspace;
              return (
                <button
                  key={item.key}
                  type="button"
                  title={collapsed ? item.label : undefined}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onNavigate(item.view)}
                  className={clsx(
                    'flex items-center shrink-0 rounded-[10px] text-[15px] leading-snug motion-safe:transition-colors cursor-pointer relative',
                    collapsed ? 'size-10 mx-auto justify-center px-0' : 'w-full min-h-11 gap-3 px-3 py-1',
                    active
                      ? 'bg-accent-soft text-accent font-medium'
                      : 'text-secondary hover:bg-subtle hover:text-primary',
                  )}
                >
                  <Icon aria-hidden="true" className="w-[18px] h-[18px] shrink-0" />
                  <span className={collapsed ? 'sr-only' : 'min-w-0 flex-1 text-left leading-tight'}>{item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={collapsed ? 'sr-only' : clsx(
                        'mono shrink-0 text-[12px] px-2 py-0.5 rounded-full leading-none',
                        item.danger
                          ? 'bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-text)]'
                          : 'bg-subtle text-secondary',
                      )}
                    >
                      {item.badge}
                    </span>
                  )}
                  {collapsed && item.badge !== undefined && item.badge > 0 && (
                    <span
                      aria-hidden="true"
                      className={clsx(
                        'absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full',
                        item.danger
                          ? 'bg-[var(--color-status-danger-text)]'
                          : 'bg-accent',
                      )}
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Footer utility dock */}
          <div className="mt-3 pt-3 border-t border-line-subtle shrink-0">
            <div
              title={sseLabel + ' · ' + remoteLabel}
              className={collapsed
                ? 'mx-auto mb-1.5 w-10 h-8 rounded-[8px] bg-subtle flex items-center justify-center'
                : 'rounded-[9px] border border-line bg-surface px-3 py-2.5 space-y-1 mb-2.5'}
            >
              <div className="flex items-center gap-1.5 text-[13px] text-primary">
                <span aria-hidden="true" className={sseDotClass} />
                <span className={collapsed ? 'sr-only' : 'truncate'}>{sseLabel}</span>
              </div>
              <div className={collapsed ? 'sr-only' : 'mono text-[12px] text-muted truncate'}>{remoteLabel}</div>
            </div>

            <div className={clsx('gap-1.5', collapsed ? 'flex flex-col items-center' : 'grid grid-cols-2')}>
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={themeLabel}
                title={themeLabel}
                className={clsx(utilityClass, utilitySurfaceClass)}
              >
                <ThemeIcon aria-hidden="true" className={utilityIconClass} />
                {!collapsed && <span>{themeLabel}</span>}
              </button>
              <button
                type="button"
                onClick={toggleLang}
                aria-label={collapsed ? languageAction : languageAction + ': ' + languageName}
                title={languageAction}
                className={clsx(utilityClass, utilitySurfaceClass)}
              >
                <Languages aria-hidden="true" className={utilityIconClass} />
                {!collapsed && <span>{languageName}</span>}
              </button>
              <button
                type="button"
                onClick={onLogout}
                aria-label={t('logout')}
                title={t('logout')}
                className={clsx(
                  utilityClass,
                  !collapsed && 'col-span-2',
                  'text-secondary hover:bg-[var(--color-status-danger-bg)] hover:text-[var(--color-status-danger-text)]',
                )}
              >
                <LogOut aria-hidden="true" className={utilityIconClass} />
                {!collapsed && <span>{t('logout')}</span>}
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        {/* Mobile Top Bar */}
        <header className="lg:hidden h-[52px] px-3.5 flex items-center justify-between bg-sidebar border-b border-line sticky top-0 z-30 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-[26px] h-[26px] rounded-[6px] bg-brand text-white flex items-center justify-center font-bold text-[13px]">
              T
            </div>
            <span className="text-[15px] font-semibold">{t('appTitle')}</span>
            <span
              className={clsx(
                'w-[7px] h-[7px] rounded-full',
                sseStatus === 'live' ? 'bg-[var(--color-status-success-text)]' : 'bg-muted',
              )}
            />
            <span className="text-[11px] text-secondary mono">{sseStatus === 'live' ? 'SSE' : '...'}</span>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            className="w-8 h-8 rounded-[8px] bg-subtle flex items-center justify-center text-secondary cursor-pointer"
            aria-label={t('toggleTheme')}
            title={t('toggleTheme')}
          >
            {theme === 'dark' ? <Moon aria-hidden="true" className="w-4 h-4" /> : <Sun aria-hidden="true" className="w-4 h-4" />}
          </button>
        </header>

        {/* Page Content */}
        <main className="flex-1 min-w-0 px-3.5 pt-3.5 pb-24 sm:px-4 sm:pt-4 lg:p-6 max-w-[1600px] w-full mx-auto">
          {children}
        </main>

        {/* Mobile Bottom 4-Tab Bar */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-[62px] bg-sidebar border-t border-line grid grid-cols-4 px-2 pt-1 pb-1.5">
          {(
            [
              { key: 'overview', label: t('mobOverview'), view: 'overview' as ViewKey, icon: LayoutDashboard },
              { key: 'transfers', label: t('mobTransfers'), view: 'transfers' as ViewKey, icon: ArrowLeftRight },
              { key: 'watches', label: t('mobWatches'), view: 'watches' as ViewKey, icon: Eye },
              { key: 'more', label: t('mobMore'), view: 'media' as ViewKey, icon: MoreHorizontal },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const isMore = tab.key === 'more';
            const active = isMore
              ? workspace === 'media-archive' || workspace === 'logs' || workspace === 'settings'
              : workspace === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                aria-current={active ? 'page' : undefined}
                aria-haspopup={isMore ? 'dialog' : undefined}
                aria-expanded={isMore ? moreOpen : undefined}
                aria-controls={isMore ? moreId : undefined}
                onClick={() => {
                  if (isMore) setMoreOpen(true);
                  else onNavigate(tab.view);
                }}
                className={clsx(
                  'flex flex-col items-center justify-center gap-1 text-[11px] cursor-pointer',
                  active ? 'text-accent font-medium' : 'text-muted',
                )}
              >
                <Icon className="w-[18px] h-[18px]" />
                <span>
                  {tab.label}
                  {isMore && (counts.failedItems || 0) > 0 ? ` ·${counts.failedItems}` : ''}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Mobile "更多" Sheet */}
        {moreOpen && (
          <div className="lg:hidden fixed inset-0 z-50 flex items-end">
            <div
              className="fixed inset-0 bg-black/45"
              onClick={() => setMoreOpen(false)}
            />
            <div
              id={moreId}
              role="dialog"
              aria-modal="true"
              aria-label={t('allWorkspaces')}
              className="relative z-10 w-full bg-surface rounded-t-2xl border-t border-line p-4 pb-7 space-y-2 shadow-2xl"
            >
              <div className="text-[13px] font-semibold text-secondary pb-1">{t('allWorkspaces')}</div>
              {(
                [
                  { key: 'media-archive', view: 'media' as ViewKey, label: t('navMedia'), icon: FolderArchive },
                  { key: 'logs', view: 'system-logs' as ViewKey, label: t('navLogs'), icon: FileText },
                  { key: 'settings', view: 'settings' as ViewKey, label: t('navSettings'), icon: Settings },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = workspace === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      setMoreOpen(false);
                      onNavigate(item.view);
                    }}
                    className={clsx(
                      'w-full flex items-center gap-3 h-11 px-3 rounded-[10px] text-[14px] cursor-pointer',
                      active ? 'bg-accent-soft text-accent font-medium' : 'text-primary hover:bg-subtle',
                    )}
                  >
                    <Icon aria-hidden="true" className="w-4 h-4" />
                    <span>{item.label}</span>
                    {item.key === 'media-archive' && (counts.failedItems || 0) > 0 && (
                      <span className="ml-auto mono text-[12px] px-2 py-0.5 rounded-full bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-text)]">
                        {counts.failedItems}
                      </span>
                    )}
                  </button>
                );
              })}
              <div className="pt-2 border-t border-line flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    toggleLang();
                    setMoreOpen(false);
                  }}
                  className="flex-1 h-9 rounded-[8px] bg-subtle text-secondary text-[13px] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Radio aria-hidden="true" className="w-4 h-4" />
                  {lang === 'zh' ? t('switchToEnglish') : t('switchToChinese')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onLogout();
                  }}
                  className="flex-1 h-9 rounded-[8px] bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-text)] text-[13px] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <LogOut aria-hidden="true" className="w-4 h-4" />
                  {t('logout')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
