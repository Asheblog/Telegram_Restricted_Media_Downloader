import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { OverviewPage } from './OverviewPage';
import { I18nProvider } from '../contexts/I18nContext';
import { ToastProvider } from '../components/ui';

it('labels each active-task count and exposes the failed-items KPI as a button', () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
  client.setQueryData(['tasks'], { task_stats: { running_tasks: 2, pending_tasks: 3, paused_tasks: 4, failed_items: 5 } });
  const navigate = vi.fn();
  render(
    <I18nProvider>
      <QueryClientProvider client={client}>
        <ToastProvider><OverviewPage onNavigate={navigate} /></ToastProvider>
      </QueryClientProvider>
    </I18nProvider>,
  );
  expect(screen.getByText('2 运行中 · 3 排队中 · 4 已暂停')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /待处理失败项/ }));
  expect(navigate).toHaveBeenCalledWith('media');
});
