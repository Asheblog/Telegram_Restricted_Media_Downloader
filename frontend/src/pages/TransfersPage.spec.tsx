import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../components/ui';
import { I18nProvider, useI18n } from '../contexts/I18nContext';
import type { TasksResponse } from '../api/types';
import { TransfersPage } from './TransfersPage';

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
  } as Response;
}

function mockFetch(handler: (url: string, init: RequestInit) => Response | undefined) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const response = handler(url, init ?? {});
    if (!response) throw new Error(`Unexpected fetch: ${init?.method ?? 'GET'} ${url}`);
    return response;
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

function renderPage(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider><ToastProvider>{ui}</ToastProvider></I18nProvider>
    </QueryClientProvider>,
  );
}

function LanguageToggle() {
  const { toggleLang } = useI18n();
  return <button onClick={toggleLang}>toggle-test-language</button>;
}

const tasksResponse: TasksResponse = {
  tasks: [
    {
      id: 1,
      title: '',
      source_link: 'https://t.me/demo_channel',
      target_link: 'https://t.me/pikpak_bot',
      target_profile: 'pikpak',
      start_id: null,
      end_id: null,
      include_comment: false,
      resolve_deep_link: false,
      archive_by_author: false,
      archive_title_source: 'auto',
      execution_mode: 'web_queue',
      watch_id: null,
      status: 'running',
      total_items: 10,
      completed_items: 2,
      failed_items: 0,
      success_items: 2,
      skipped_items: 0,
      running_items: 1,
      pending_items: 7,
      terminal_items: 2,
      progress_percent: 20,
      display_file_name: 'video.mp4',
      error_message: '',
      assignment_completed: false,
      created_at: '2026-12-20T10:00:00+00:00',
      updated_at: '2026-12-20T10:00:00+00:00',
      started_at: null,
      finished_at: null,
      can_pause: true,
      can_resume: false,
      can_retry: false,
      can_delete: true,
    },
  ],
  task_stats: {
    total_tasks: 1,
    completed_tasks: 0,
    running_tasks: 1,
    failed_tasks: 0,
    pending_tasks: 0,
    paused_tasks: 0,
    failed_items: 0,
  },
};

const operationsResponse = {
  operations: [
    {
      id: 'channel_download-2',
      type: 'channel_download',
      status: 'failure',
      payload: { chat_link: 'https://t.me/demo_channel', include_comment: false },
      error_message: 'chat link unavailable',
      created_at: '2026-12-20T10:02:00+00:00',
      updated_at: '2026-12-20T10:02:00+00:00',
    },
    {
      id: 'upload-1',
      type: 'upload',
      status: 'success',
      payload: { path: '/app/downloads' },
      error_message: null,
      created_at: '2026-12-20T10:01:00+00:00',
      updated_at: '2026-12-20T10:01:00+00:00',
    },
    {
      id: 'channel_download-0',
      type: 'channel_download',
      status: 'pending',
      payload: { chat_link: 'https://t.me/queued_channel' },
      error_message: null,
      created_at: '2026-12-20T10:00:00+00:00',
      updated_at: '2026-12-20T10:00:00+00:00',
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('TransfersPage', () => {
  it('renders real operation fields in backend order and shows errors alongside details', async () => {
    mockFetch((url) => {
      if (url === '/api/tasks') return jsonResponse(tasksResponse);
      if (url === '/api/operations') return jsonResponse(operationsResponse);
      return undefined;
    });

    renderPage(<TransfersPage initialTab="operations" />);

    expect(await screen.findByText('/app/downloads')).toBeInTheDocument();
    const operationList = screen.getByText('/app/downloads').closest('.divide-y') as HTMLElement;
    expect(within(operationList).getAllByText('频道下载')).toHaveLength(2);
    expect(within(operationList).getAllByText('本地上传')).toHaveLength(1);
    expect(screen.getByText('https://t.me/demo_channel')).toBeInTheDocument();
    expect(screen.getByText('chat link unavailable')).toBeInTheDocument();
    expect(screen.getByText('失败')).toBeInTheDocument();
    expect(screen.getByText('已完成')).toBeInTheDocument();
    expect(screen.getByText('排队中')).toBeInTheDocument();

    const newest = screen.getByText('https://t.me/demo_channel');
    const middle = screen.getByText('/app/downloads');
    const oldest = screen.getByText('https://t.me/queued_channel');
    expect(newest.compareDocumentPosition(middle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(middle.compareDocumentPosition(oldest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('deletes tasks from both desktop table and mobile cards', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetchMock = mockFetch((url, init) => {
      const method = init.method ?? 'GET';
      calls.push({ url, method });
      if (url === '/api/tasks' && method === 'GET') return jsonResponse(tasksResponse);
      if (url === '/api/tasks/1' && method === 'DELETE') return jsonResponse({ deleted: true, task_id: 1 });
      return undefined;
    });

    renderPage(<TransfersPage />);

    const deleteButtons = await screen.findAllByRole('button', { name: /^删除任务/ });
    const desktopDelete = deleteButtons.find((button) => button.closest('table'));
    const mobileDelete = deleteButtons.find((button) => !button.closest('table'));
    expect(desktopDelete).toBeTruthy();
    expect(mobileDelete).toBeTruthy();

    fireEvent.click(mobileDelete!);
    await waitFor(() =>
      expect(calls).toContainEqual({ url: '/api/tasks/1', method: 'DELETE' }),
    );
    expect(await screen.findByText('任务 #1 已删除')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tasks/1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('submits archive title source and a complete media type override', async () => {
    const fetchMock = mockFetch((url, init) => {
      if (url === '/api/tasks' && init.method === 'GET') return jsonResponse(tasksResponse);
      if (url === '/api/tasks' && init.method === 'POST') return jsonResponse({ task_id: 77 }, 201);
      return undefined;
    });

    renderPage(<TransfersPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /新建转存任务/ })[0]);
    fireEvent.change(screen.getByLabelText('来源链接'), {
      target: { value: 'https://t.me/demo_channel' },
    });
    fireEvent.change(screen.getByLabelText('起始消息 ID（可选）'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('结束消息 ID（可选）'), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText('归档标题来源'), { target: { value: 'title' } });

    fireEvent.click(screen.getByRole('radio', { name: '自定义' }));
    for (const label of ['音频', '文件', '语音', '文本', '动图', '圆形视频']) {
      fireEvent.click(screen.getByRole('checkbox', { name: label }));
    }

    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => url === '/api/tasks' && init?.method === 'POST',
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(String(post![1]?.body))).toEqual({
        source_link: 'https://t.me/demo_channel',
        target_profile: 'pikpak',
        target_link: 'https://t.me/pikpak_bot',
        include_comment: false,
        resolve_deep_link: false,
        archive_by_author: false,
        archive_title_source: 'title',
        media_types: {
          video: true,
          photo: true,
          live_photo: true,
          audio: false,
          document: false,
          voice: false,
          text: false,
          animation: false,
          video_note: false,
        },
        topic_ids: null,
        start_id: 100,
        end_id: 200,
      });
    });
  });

  it('submits deduplicated sorted topic_ids and rejects invalid topic_ids', async () => {
    const fetchMock = mockFetch((url, init) => {
      if (url === '/api/tasks' && init.method === 'GET') return jsonResponse(tasksResponse);
      if (url === '/api/tasks' && init.method === 'POST') return jsonResponse({ task_id: 81 }, 201);
      return undefined;
    });

    renderPage(<TransfersPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /新建转存任务/ })[0]);
    fireEvent.change(screen.getByLabelText('来源链接'), {
      target: { value: 'https://t.me/demo_channel' },
    });
    const topicInput = screen.getByLabelText('话题 ID 过滤（可选）');
    fireEvent.change(topicInput, { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));
    expect(await screen.findByText('话题 ID 必须是正整数（逗号或空格分隔）')).toBeInTheDocument();
    expect(topicInput).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    fireEvent.change(topicInput, { target: { value: '42, 1, 42' } });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => url === '/api/tasks' && init?.method === 'POST',
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(String(post![1]?.body)).topic_ids).toEqual([1, 42]);
    });
  });

  it('inherits media types and uses auto title source by default', async () => {
    const fetchMock = mockFetch((url, init) => {
      if (url === '/api/tasks' && init.method === 'GET') return jsonResponse(tasksResponse);
      if (url === '/api/tasks' && init.method === 'POST') return jsonResponse({ task_id: 78 }, 201);
      return undefined;
    });

    renderPage(<TransfersPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /新建转存任务/ })[0]);
    fireEvent.change(screen.getByLabelText('来源链接'), {
      target: { value: 'https://t.me/demo_channel' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => url === '/api/tasks' && init?.method === 'POST',
      );
      expect(post).toBeTruthy();
      const body = JSON.parse(String(post![1]?.body));
      expect(body.archive_title_source).toBe('auto');
      expect(body.media_types).toBeNull();
      expect(body.topic_ids).toBeNull();
      expect(body.start_id).toBeNull();
      expect(body.end_id).toBeNull();
    });
  });

  it('rejects a lone start or end ID and shows an inline error without posting', async () => {
    const fetchMock = mockFetch((url, init) => {
      if (url === '/api/tasks' && init.method === 'GET') return jsonResponse(tasksResponse);
      if (url === '/api/tasks' && init.method === 'POST') return jsonResponse({ task_id: 79 }, 201);
      return undefined;
    });

    renderPage(<TransfersPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /新建转存任务/ })[0]);
    fireEvent.change(screen.getByLabelText('来源链接'), {
      target: { value: 'https://t.me/demo_channel' },
    });
    const startInput = screen.getByLabelText('起始消息 ID（可选）');
    const endInput = screen.getByLabelText('结束消息 ID（可选）');
    fireEvent.change(startInput, { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    expect(await screen.findByText(/必须与起始消息 ID 同时填写/)).toBeInTheDocument();
    expect(endInput).toHaveAttribute('aria-invalid', 'true');
    expect(endInput.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === 'POST'),
    ).toBe(false);

    fireEvent.change(endInput, { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => url === '/api/tasks' && init?.method === 'POST',
      );
      expect(post).toBeTruthy();
      const body = JSON.parse(String(post![1]?.body));
      expect(body.start_id).toBe(100);
      expect(body.end_id).toBe(200);
    });
  });

  it('rejects non-numeric message IDs with an inline error without posting', async () => {
    const fetchMock = mockFetch((url, init) => {
      if (url === '/api/tasks' && init.method === 'GET') return jsonResponse(tasksResponse);
      if (url === '/api/tasks' && init.method === 'POST') return jsonResponse({ task_id: 80 }, 201);
      return undefined;
    });

    renderPage(<TransfersPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /新建转存任务/ })[0]);
    fireEvent.change(screen.getByLabelText('来源链接'), {
      target: { value: 'https://t.me/demo_channel' },
    });
    const startInput = screen.getByLabelText('起始消息 ID（可选）');
    fireEvent.change(startInput, { target: { value: 'abc' } });
    fireEvent.change(screen.getByLabelText('结束消息 ID（可选）'), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    expect(await screen.findByText(/起始消息 ID.*正整数/)).toBeInTheDocument();
    expect(startInput).toHaveAttribute('aria-invalid', 'true');
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === 'POST'),
    ).toBe(false);
  });

  it('switches transfer tabs, forms and status badges live to English', async () => {
    mockFetch((url) => {
      if (url === '/api/tasks') return jsonResponse(tasksResponse);
      return undefined;
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
        <I18nProvider>
          <LanguageToggle />
          <ToastProvider><TransfersPage /></ToastProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    await screen.findAllByText('https://t.me/demo_channel');
    expect(screen.getByRole('button', { name: '暂停任务 #1' })).toBeInTheDocument();
    expect(screen.getAllByText('运行中').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '全部 1' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'toggle-test-language' }));
    expect(screen.getByRole('heading', { name: 'Transfers & Downloads' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByText('Running').length).toBeGreaterThan(0);
    expect(screen.getByRole('columnheader', { name: 'Status' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause task #1' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Delete task #1' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Details' }).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'New Transfer Task' }));
    expect(screen.getByLabelText('Source Link')).toBeInTheDocument();
    expect(screen.getByLabelText('Start message ID (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('End message ID (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('Target Profile')).toBeInTheDocument();
    expect(screen.getByLabelText('Archive Title Source')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Include comments' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Use system settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Task' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Channel Download' }));
    expect(screen.getByLabelText('Channel links (one per line)')).toBeInTheDocument();
    expect(screen.getByLabelText('Start date (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('Keyword filter (optional, comma-separated)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Download Task' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create Download Task' }));
    expect(await screen.findByText('Enter at least one channel link')).toBeInTheDocument();
    expect(screen.queryByText('请输入至少一条频道链接')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Local Upload' }));
    expect(screen.getByLabelText('Local directory or file path')).toBeInTheDocument();
    expect(screen.getByLabelText('Target channel link')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Upload subdirectories recursively' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Upload Task' })).toBeInTheDocument();
  });

  it('shows loading and retryable error states for transfer tasks', async () => {
    let rejectTasks!: (error: Error) => void;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/tasks') return new Promise<Response>((_, reject) => { rejectTasks = reject; });
      return Promise.reject(new Error('unexpected'));
    }));
    renderPage(<TransfersPage />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载转存任务…');
    rejectTasks(new Error('network down'));
    expect(await screen.findByRole('alert')).toHaveTextContent('加载转存任务失败：network down');
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });

  it('loads watch fallback tasks with live byte progress and speed', async () => {
    const calls: string[] = [];
    const counts = { total: 102, active: 3, running: 1, pending: 1, paused: 1, completed: 99, failed: 0 };
    mockFetch((url) => {
      calls.push(url);
      if (url === '/api/tasks') {
        return jsonResponse({
          ...tasksResponse,
          watch_inline_stats: counts,
        });
      }
      if (url === '/api/tasks?execution_mode=watch_inline&limit=100' ||
          url === '/api/tasks?execution_mode=watch_inline&limit=100&status=running') {
        return jsonResponse({
          counts,
          tasks: [{
            ...tasksResponse.tasks[0],
            id: 88,
            execution_mode: 'watch_inline',
            watch_id: 'forward:a->b',
            display_file_name: 'telegram-fallback.mp4',
            active_phase: 'uploading',
            active_progress_current: 40 * 1024 * 1024,
            active_progress_total: 100 * 1024 * 1024,
            active_progress_percent: 40,
            active_speed_bps: 512 * 1024,
          }],
        });
      }
      return undefined;
    });

    renderPage(<TransfersPage />);
    await screen.findAllByText('https://t.me/demo_channel');
    fireEvent.click(screen.getByRole('button', { name: /监听回退/ }));

    expect(await screen.findByRole('button', { name: /监听回退/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /监听回退/ }));

    const table = await screen.findByRole('table');
    expect(within(table).getByText('telegram-fallback.mp4')).toBeInTheDocument();
    expect(within(table).getByText(/上传中/)).toBeInTheDocument();
    expect(within(table).getByText(/40%/)).toBeInTheDocument();
    expect(within(table).getByText(/512 KB\/s/)).toBeInTheDocument();
    expect(calls).toContain('/api/tasks?execution_mode=watch_inline&limit=100');
    fireEvent.click(screen.getByRole('button', { name: '运行/排队 2' }));
    expect(await within(await screen.findByRole('table')).findByText('telegram-fallback.mp4')).toBeInTheDocument();
    expect(calls).toContain('/api/tasks?execution_mode=watch_inline&limit=100&status=running');
  });
});
