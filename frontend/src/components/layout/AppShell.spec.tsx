import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../contexts/I18nContext';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { AppShell } from './AppShell';

function renderShell(onLogout = vi.fn(), failedItems = 1) {
  return render(
    <StrictMode>
      <ThemeProvider>
        <I18nProvider>
          <AppShell
            workspace="overview"
            onNavigate={vi.fn()}
            version="0.2.273"
            sseStatus="live"
            activeRemote="pikpak"
            counts={{ activeTasks: 1, watches: 2, failedItems }}
            onLogout={onLogout}
          >
            <div>content</div>
          </AppShell>
        </I18nProvider>
      </ThemeProvider>
    </StrictMode>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AppShell sidebar collapse and footer layout', () => {
  it('restores the sidebar after remount and saves each toggle once', () => {
    const { unmount } = renderShell();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const sidebarWrites = () => setItem.mock.calls.filter(([key]) => key === 'trmd_sidebar_collapsed');
    const sidebar = within(screen.getByRole('complementary'));

    const toggle = sidebar.getByRole('button', { name: '折叠侧栏' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(sidebar.getByText('TRMD Console')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(sidebarWrites()).toEqual([['trmd_sidebar_collapsed', '1']]);
    unmount();

    renderShell();
    const expand = screen.getByRole('button', { name: '展开侧栏', expanded: false });
    fireEvent.click(expand);
    expect(expand).toHaveAttribute('aria-expanded', 'true');
    expect(sidebarWrites()).toEqual([
      ['trmd_sidebar_collapsed', '1'],
      ['trmd_sidebar_collapsed', '0'],
    ]);
  });

  it('keeps connection text and utility actions available in the collapsed dock', () => {
    localStorage.setItem('trmd_sidebar_collapsed', '1');
    localStorage.setItem('trmd_theme_v2', 'light');
    const logout = vi.fn();
    renderShell(logout);
    const sidebar = within(screen.getByRole('complementary'));

    expect(sidebar.getByText('SSE 实时推送')).toBeInTheDocument();
    expect(sidebar.getByText('PikPak · pikpak')).toBeInTheDocument();
    expect(sidebar.getByRole('button', { name: '工作台概览', current: 'page' })).toBeInTheDocument();
    expect(sidebar.getByRole('button', { name: '媒体与归档 1' })).toBeInTheDocument();
    fireEvent.click(sidebar.getByRole('button', { name: '浅色' }));
    expect(sidebar.getByRole('button', { name: '暗色' })).toBeInTheDocument();
    fireEvent.click(sidebar.getByRole('button', { name: '切换语言' }));
    expect(sidebar.getByRole('button', { name: 'Expand sidebar', expanded: false })).toBeInTheDocument();
    expect(sidebar.getByRole('button', { name: 'Sign Out' })).toBeInTheDocument();
    fireEvent.click(sidebar.getByRole('button', { name: 'Expand sidebar', expanded: false }));
    expect(sidebar.getByText('WORKSPACE')).toBeInTheDocument();
    expect(sidebar.getByRole('button', { name: 'Overview', current: 'page' })).toBeInTheDocument();
    fireEvent.click(sidebar.getByRole('button', { name: 'Sign Out' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('exposes mobile navigation state and an accessible more-sheet that follows language', () => {
    renderShell();
    const moreTab = screen.getByRole('button', { name: '更多 ·1' });
    expect(moreTab).toHaveAttribute('aria-haspopup', 'dialog');
    expect(moreTab).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(moreTab);

    expect(moreTab).toHaveAttribute('aria-expanded', 'true');
    const dialog = screen.getByRole('dialog', { name: '全部工作区' });
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /系统设置/ })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '切换 English' }));
    expect(screen.queryByRole('dialog', { name: '全部工作区' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'More ·1' }));
    const englishDialog = screen.getByRole('dialog', { name: 'All Workspaces' });
    expect(within(englishDialog).getByRole('button', { name: /Settings/ })).toBeInTheDocument();
    const sidebar = within(screen.getByRole('complementary'));
    expect(sidebar.getByRole('button', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Toggle theme' })).toBeInTheDocument();
  });

  it('reserves bottom navigation space at the small breakpoint', () => {
    renderShell();
    expect(screen.getByRole('main')).toHaveClass('pb-24', 'sm:px-4', 'sm:pt-4', 'lg:p-6');
  });

  it('uses comfortable desktop sidebar typography and row spacing and switches cleanly to compact collapsed rail', () => {
    renderShell();
    const aside = screen.getByRole('complementary');
    expect(aside).toHaveClass('w-[240px]');
    const nav = within(aside).getByRole('navigation');
    expect(nav).toHaveClass('gap-2');
    const overviewBtn = within(aside).getByRole('button', { name: '工作台概览', current: 'page' });
    expect(overviewBtn).toHaveClass('min-h-11', 'text-[15px]', 'gap-3');

    fireEvent.click(within(aside).getByRole('button', { name: '折叠侧栏' }));
    expect(aside).toHaveClass('w-[68px]');
    const collapsedOverview = within(aside).getByRole('button', { name: '工作台概览', current: 'page' });
    expect(collapsedOverview).toHaveClass('size-10');
  });

  it('allows long English labels to wrap without clipping the numeric badge', () => {
    localStorage.setItem('trmd_lang_v2', 'en');
    renderShell(vi.fn(), 1234567);
    const sidebar = within(screen.getByRole('complementary'));
    for (const [label, count] of [['Transfers & Downloads', '1'], ['Media & Archive', '1234567']]) {
      const button = within(sidebar.getByRole('button', { name: label + ' ' + count }));
      expect(button.getByText(label)).not.toHaveClass('truncate');
      expect(button.getByText(count)).toHaveClass('shrink-0');
    }
  });

  it('keeps the collapsed badge dot at the button corner, away from the icon', () => {
    localStorage.setItem('trmd_sidebar_collapsed', '1');
    renderShell();
    const sidebar = within(screen.getByRole('complementary'));
    const media = sidebar.getByRole('button', { name: '媒体与归档 1' });
    expect(media.querySelector('span[aria-hidden="true"]')).toHaveClass('top-0.5', 'right-0.5');
  });
});
