import { useState, type ReactNode } from 'react';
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
  PanelLeftClose,
  PanelLeftOpen,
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
  const [collapsed, setCollapsed] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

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
        ? 'SSE 已暂停'
        : sseStatus === 'reconnecting'
          ? t('sseConnecting')
          : 'SSE 离线';

  return (
    <div className="min-h-screen flex bg-canvas text-primary">
      {/* Desktop Sidebar */}
      <aside
        className={clsx(
          'hidden lg:flex flex-col shrink-0 h-screen sticky top-0 bg-sidebar border-r border-line transition-all duration-200',
          collapsed ? 'w-[68px] p-2.5' : 'w-[232px] px-3 py-4',
        )}
      >
        {/* Brand */}
        <div className={clsx('flex items-center gap-2.5 pb-4 pt-1', collapsed ? 'justify-center px-0' : 'px-1.5')}>
          <div className="w-8 h-8 rounded-[8px] bg-brand text-white flex items-center justify-center font-bold text-[15px] shrink-0">
            T
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <div className="text-[13px] font-semibold leading-tight truncate">{t('appTitle')}</div>
              <div className="mono text-[11px] text-muted">v{version}</div>
            </div>
          )}
        </div>

        {!collapsed && (
          <div className="px-2 pt-2 pb-1.5 text-[11px] font-medium text-muted tracking-wide">
            工作区
          </div>
        )}

        <nav className="flex flex-col gap-1 flex-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = item.key === workspace;
            return (
              <button
                key={item.key}
                type="button"
                title={collapsed ? item.label : undefined}
                onClick={() => onNavigate(item.view)}
                className={clsx(
                  'flex items-center gap-2.5 h-9 rounded-[8px] text-[13px] transition-colors cursor-pointer',
                  collapsed ? 'justify-center px-0' : 'px-2.5',
                  active
                    ? 'bg-accent-soft text-accent font-medium'
                    : 'text-secondary hover:bg-subtle hover:text-primary',
                )}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!collapsed && <span className="flex-1 text-left truncate">{item.label}</span>}
                {!collapsed && item.badge !== undefined && item.badge > 0 && (
                  <span
                    className={clsx(
                      'mono text-[11px] px-1.5 py-0.5 rounded-full leading-none',
                      item.danger
                        ? 'bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-text)]'
                        : 'bg-subtle text-secondary',
                    )}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom SSE Status Card */}
        {!collapsed && (
          <div className="mt-3 rounded-[8px] border border-line bg-surface px-2.5 py-2 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[12px] text-primary">
              <span
                className={clsx(
                  'w-[7px] h-[7px] rounded-full shrink-0',
                  sseStatus === 'live'
                    ? 'bg-[var(--color-status-success-text)]'
                    : sseStatus === 'reconnecting'
                      ? 'bg-[var(--color-status-warning-text)]'
                      : 'bg-muted',
                )}
              />
              <span className="truncate">{sseLabel}</span>
            </div>
            <div className="mono text-[11px] text-muted truncate">
              {activeRemote ? `PikPak · ${activeRemote}` : 'TRMD 自托管控制台'}
            </div>
          </div>
        )}

        {/* Utilities */}
        <div className={clsx('flex items-center gap-1.5 pt-2.5', collapsed ? 'flex-col' : 'flex-wrap')}>
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? t('themeDark') : t('themeLight')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] bg-subtle text-[12px] text-secondary hover:text-primary cursor-pointer"
          >
            {theme === 'dark' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
            {!collapsed && <span>{theme === 'dark' ? t('themeDark') : t('themeLight')}</span>}
          </button>
          <button
            type="button"
            onClick={toggleLang}
            title="Language"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] bg-subtle text-[12px] text-secondary hover:text-primary cursor-pointer"
          >
            <Languages className="w-3.5 h-3.5" />
            {!collapsed && <span>{lang === 'zh' ? '中文' : 'EN'}</span>}
          </button>
          <button
            type="button"
            onClick={onLogout}
            title={t('logout')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] text-[12px] text-muted hover:text-[var(--color-status-danger-text)] cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            {!collapsed && <span>{t('logout')}</span>}
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="ml-auto p-1 rounded-[6px] text-muted hover:bg-subtle hover:text-primary cursor-pointer"
            title="折叠侧栏"
          >
            {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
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
            aria-label="切换主题"
          >
            {theme === 'dark' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
        </header>

        {/* Page Content */}
        <main className="flex-1 min-w-0 p-3.5 sm:p-4 lg:p-6 pb-24 lg:pb-6 max-w-[1600px] w-full mx-auto">
          {children}
        </main>

        {/* Mobile Bottom 4-Tab Bar */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-[62px] bg-sidebar border-t border-line grid grid-cols-4 px-2 pt-1 pb-1.5">
          {(
            [
              { key: 'overview', label: '概览', view: 'overview' as ViewKey, icon: LayoutDashboard },
              { key: 'transfers', label: '转存', view: 'transfers' as ViewKey, icon: ArrowLeftRight },
              { key: 'watches', label: '监听', view: 'watches' as ViewKey, icon: Eye },
              { key: 'more', label: '更多', view: 'media' as ViewKey, icon: MoreHorizontal },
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
            <div className="relative z-10 w-full bg-surface rounded-t-2xl border-t border-line p-4 pb-7 space-y-2 shadow-2xl">
              <div className="text-[13px] font-semibold text-secondary pb-1">全部工作区</div>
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
                    onClick={() => {
                      setMoreOpen(false);
                      onNavigate(item.view);
                    }}
                    className={clsx(
                      'w-full flex items-center gap-3 h-11 px-3 rounded-[10px] text-[14px] cursor-pointer',
                      active ? 'bg-accent-soft text-accent font-medium' : 'text-primary hover:bg-subtle',
                    )}
                  >
                    <Icon className="w-4 h-4" />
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
                  <Radio className="w-4 h-4" />
                  {lang === 'zh' ? '切换 English' : '切换中文'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onLogout();
                  }}
                  className="flex-1 h-9 rounded-[8px] bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-text)] text-[13px] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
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
