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

it('shows active watch_inline fallback progress and speed on OverviewPage', () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
  client.setQueryData(['tasks'], {
    tasks: [{ id: 9, status: 'running', source_link: 'https://t.me/ordinary_transfer' }],
    task_stats: { running_tasks: 1, pending_tasks: 0, paused_tasks: 0, failed_items: 0, total_tasks: 1, completed_tasks: 0, failed_tasks: 0 },
    watch_inline_stats: { total: 7, active: 7, running: 1, pending: 5, paused: 1, completed: 0, failed: 0 },
    watch_inline_active_tasks: [{
      id: 42,
      title: '',
      source_link: 'https://t.me/c/4209310295/5638',
      target_link: 'https://t.me/pikpak_bot',
      target_profile: 'pikpak',
      start_id: null,
      end_id: null,
      include_comment: false,
      resolve_deep_link: false,
      archive_by_author: false,
      archive_title_source: 'auto',
      execution_mode: 'watch_inline',
      watch_id: 'forward:https://t.me/c/4209310295->https://t.me/pikpak_bot',
      status: 'running',
      total_items: 1,
      completed_items: 0,
      failed_items: 0,
      success_items: 0,
      skipped_items: 0,
      running_items: 1,
      pending_items: 0,
      terminal_items: 0,
      progress_percent: 0,
      display_file_name: 'clip.mp4',
      error_message: '',
      assignment_completed: true,
      created_at: null,
      updated_at: null,
      started_at: null,
      finished_at: null,
      can_pause: true,
      can_resume: false,
      can_retry: false,
      can_delete: true,
      active_phase: 'uploading',
      active_progress_current: 50 * 1024 * 1024,
      active_progress_total: 100 * 1024 * 1024,
      active_progress_percent: 50,
      active_speed_bps: 2960 * 1024,
    }, ...Array.from({ length: 5 }, (_, i) => ({
      id: 41 - i,
      status: 'pending',
      execution_mode: 'watch_inline',
      display_file_name: `queued-${i}.mp4`,
    }))],
  });
  const navigate = vi.fn();
  render(
    <I18nProvider>
      <QueryClientProvider client={client}>
        <ToastProvider><OverviewPage onNavigate={navigate} /></ToastProvider>
      </QueryClientProvider>
    </I18nProvider>,
  );
  expect(screen.getByText('https://t.me/ordinary_transfer')).toBeInTheDocument();
  expect(screen.getByText(/6 监听回退/)).toBeInTheDocument();
  expect(screen.getByText('clip.mp4')).toBeInTheDocument();
  expect(screen.getAllByText('监听回退')).toHaveLength(5);
  expect(screen.getByText(/上传中/)).toBeInTheDocument();
  expect(screen.getByText(/50%/)).toBeInTheDocument();
  expect(screen.getByText(/2\.89 MB\/s/)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: '查看监听' })[0]);
  expect(navigate).toHaveBeenCalledWith('watches');
});
