import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../contexts/I18nContext';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { AppShell } from './AppShell';

function renderShell(onLogout = vi.fn()) {
  return render(
    <ThemeProvider>
      <I18nProvider>
        <AppShell
          workspace="overview"
          onNavigate={vi.fn()}
          version="0.2.273"
          sseStatus="live"
          activeRemote="pikpak"
          counts={{ activeTasks: 1, watches: 2, failedItems: 1 }}
          onLogout={onLogout}
        >
          <div>content</div>
        </AppShell>
      </I18nProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('AppShell sidebar collapse and footer layout', () => {
  it('renders edge-mounted collapse toggle and persists collapsed state', () => {
    renderShell();

    const toggle = screen.getByRole('button', { name: '折叠侧栏' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByText('TRMD Console').length).toBeGreaterThan(0);
    expect(screen.getByText('SSE 实时推送')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '退出登录' })).toBeInTheDocument();

    fireEvent.click(toggle);

    const expandBtn = screen.getByRole('button', { name: '展开侧栏' });
    expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
    expect(localStorage.getItem('trmd_sidebar_collapsed')).toBe('1');
    expect(screen.getByRole('button', { name: '浅色' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Language' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '退出登录' })).toBeInTheDocument();
  });
});
