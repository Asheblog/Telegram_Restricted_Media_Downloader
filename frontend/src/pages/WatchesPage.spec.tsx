import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WatchesPage } from './WatchesPage';
import { api } from '../api/client';
import type { WatchEventsResponse } from '../api/types';
import { formatClock, formatTime } from '../lib/format';
import { ToastProvider } from '../components/ui';
import { I18nProvider, useI18n } from '../contexts/I18nContext';

const WATCH = {
  id: 'watch-forward', type: 'forward', source_link: 'https://t.me/example_watch_forward',
  target_link: 'https://t.me/example_watch_target', status: 'running',
  today_count: 3, event_count: 20, deferred_comment_count: 0,
};

const DOWNLOAD_WATCH = {
  id: 'watch-download', type: 'download', source_link: 'https://t.me/example_watch_download', status: 'running',
};

function makeEventsResponse(limit: number, offset: number, total = 20): WatchEventsResponse {
  return {
    total,
    status_counts: { all: 20, success: 15, skipped: 5, failure: 0 },
    events: Array.from({ length: Math.min(limit, Math.max(0, total - offset)) }, (_, i) => ({
      id: offset + i + 1,
      watch_id: WATCH.id,
      status: 'success',
      message: '转发成功 #' + (offset + i + 1),
      created_at: '2026-12-22T01:00:00Z',
    })),
  };
}

function mountWatches() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <WatchesPage sseLive />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return client;
}

function mockWatchesApi({
  watches = [WATCH, DOWNLOAD_WATCH],
  loadEvents = (url: URL) => makeEventsResponse(
    Number(url.searchParams.get('limit')),
    Number(url.searchParams.get('offset')),
    url.searchParams.get('status') === 'success' ? 15 : 20,
  ),
  getDownloadCount = () => 10,
}: {
  watches?: (typeof WATCH | typeof DOWNLOAD_WATCH)[];
  loadEvents?: (url: URL) => WatchEventsResponse | Promise<WatchEventsResponse>;
  getDownloadCount?: () => number;
} = {}) {
  const eventCalls: URL[] = [];
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname === '/api/watches') return { watches } as never;
    if (url.pathname === '/api/settings') return { settings: {}, schema: {} } as never;
    if (url.pathname.endsWith('/events')) {
      eventCalls.push(url);
      return (await loadEvents(url)) as never;
    }
    if (url.pathname.endsWith('/download-tasks')) {
      return {
        tasks: Array.from({ length: getDownloadCount() }, (_, i) => ({
          id: i + 1, status: 'completed', display_file_name: '下载任务 ' + (i + 1),
          completed_items: 1, total_items: 1, updated_at: '2026-12-22T01:00:00Z',
        })),
      } as never;
    }
    if (url.pathname.endsWith('/deferred-comments')) {
      return {
        captures: Array.from({ length: 10 }, (_, i) => ({
          id: i + 1, source_message_id: 100 + i, watch_id: WATCH.id, status: 'done', due_at: 1797901200,
        })),
      } as never;
    }
    throw new Error('Unexpected request: ' + path);
  });
  return eventCalls;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('WatchesPage event stream pagination', () => {
  it('opens a different watch in all-time scope after browsing today on the first watch', async () => {
    const otherWatch = { ...WATCH, id: 'watch-other', source_link: 'https://t.me/example_watch_other', today_count: 1 };
    const eventCalls = mockWatchesApi({ watches: [WATCH, otherWatch] });
    mountWatches();
    const table = await screen.findByRole('table');
    fireEvent.click(within(table).getByRole('button', { name: '今日 3' }));
    expect(await screen.findByText('转发成功 #1')).toBeInTheDocument();
    expect(eventCalls.at(-1)?.searchParams.get('today')).toBe('1');

    fireEvent.click(within(table).getByRole('button', { name: 't.me/example_watch_other' }));
    expect(await screen.findByText('转发成功 #1')).toBeInTheDocument();
    expect(eventCalls.at(-1)?.pathname).toBe('/api/watches/watch-other/events');
    expect(eventCalls.at(-1)?.searchParams.get('today')).toBeNull();
    expect(screen.getByRole('button', { name: '全部时间' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('renders the requested page and resets the first request on filter, page-size and watch changes', async () => {
    const eventCalls = mockWatchesApi();
    mountWatches();
    fireEvent.click(await screen.findByText(WATCH.source_link));

    const summary = await screen.findByText('第 1 / 3 页 · 共 20 条');
    expect(eventCalls[0].searchParams.get('limit')).toBe('8');
    expect(eventCalls[0].searchParams.get('offset')).toBe('0');
    expect(screen.getByText('转发成功 #8')).toBeInTheDocument();
    expect(screen.queryByText('转发成功 #9')).not.toBeInTheDocument();
    const pageSizeSelect = screen.getByLabelText('每页显示条数');
    expect(pageSizeSelect).toHaveClass('w-auto', 'h-[28px]', 'text-[12px]');
    expect(pageSizeSelect).not.toHaveClass('w-full');
    const controls = pageSizeSelect.parentElement;
    expect(summary.nextElementSibling).toBe(controls);
    expect(controls?.firstElementChild).toBe(pageSizeSelect);
    expect(controls?.lastElementChild).toContainElement(screen.getByRole('button', { name: '上一页' }));
    expect(controls?.lastElementChild).toContainElement(screen.getByRole('button', { name: '下一页' }));

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('转发成功 #9')).toBeInTheDocument();
    expect(screen.queryByText('转发成功 #8')).not.toBeInTheDocument();
    expect(eventCalls.at(-1)?.searchParams.get('offset')).toBe('8');

    fireEvent.click(screen.getByRole('button', { name: '成功 15' }));
    expect(await screen.findByText('第 1 / 2 页 · 共 15 条')).toBeInTheDocument();
    expect(eventCalls.find((url) => url.searchParams.get('status') === 'success')?.searchParams.get('offset')).toBe('0');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('转发成功 #9')).toBeInTheDocument();
    const pageSize = screen.getByLabelText('每页显示条数');
    expect(screen.getByRole('option', { name: '10 条/页' })).toBeInTheDocument();
    fireEvent.change(pageSize, { target: { value: '5' } });
    expect(await screen.findByText('转发成功 #5')).toBeInTheDocument();
    expect(screen.queryByText('转发成功 #6')).not.toBeInTheDocument();
    expect(eventCalls.at(-1)?.searchParams.get('limit')).toBe('5');
    expect(eventCalls.at(-1)?.searchParams.get('offset')).toBe('0');
    expect(eventCalls.at(-1)?.searchParams.get('status')).toBe('success');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('转发成功 #6')).toBeInTheDocument();
    fireEvent.click(screen.getByText(DOWNLOAD_WATCH.source_link));
    expect(await screen.findByText('转发成功 #1')).toBeInTheDocument();
    expect(eventCalls.find((url) => url.pathname.includes(DOWNLOAD_WATCH.id))?.searchParams.get('offset')).toBe('0');
  });

  it('keeps pagination controls in place and shows loading, not empty or stale rows, while a page loads', async () => {
    let finishPage!: (response: WatchEventsResponse) => void;
    const nextPage = new Promise<WatchEventsResponse>((resolve) => { finishPage = resolve; });
    mockWatchesApi({
      loadEvents: (url) => url.searchParams.get('offset') === '8' ? nextPage : makeEventsResponse(8, 0),
    });
    mountWatches();
    fireEvent.click(await screen.findByText(WATCH.source_link));
    expect(await screen.findByText('转发成功 #8')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByRole('status')).toHaveTextContent('正在读取事件流');
    expect(screen.getByLabelText('每页显示条数')).toBeInTheDocument();
    expect(screen.queryByText('暂无事件记录')).not.toBeInTheDocument();
    expect(screen.queryByText('转发成功 #8')).not.toBeInTheDocument();
    finishPage(makeEventsResponse(8, 8));
    expect(await screen.findByText('转发成功 #9')).toBeInTheDocument();
  });
});

function LanguageControl() {
  const { toggleLang } = useI18n();
  return <button onClick={toggleLang}>Switch test language</button>;
}

it('opens the inspector from a keyboard-accessible rule and switches the drawer and pager to English', async () => {
  mockWatchesApi();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <I18nProvider>
      <LanguageControl />
      <QueryClientProvider client={client}>
        <ToastProvider><WatchesPage sseLive /></ToastProvider>
      </QueryClientProvider>
    </I18nProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Switch test language' }));
  fireEvent.click(screen.getByRole('button', { name: 'New Watch' }));
  expect(screen.getByLabelText('Source channel links (one per line)')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Create Watch' }));
  expect(screen.getAllByText('Enter a source channel link.').length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  const rule = await screen.findByRole('button', { name: WATCH.source_link });
  expect(rule).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(rule);
  expect(rule).toHaveAttribute('aria-pressed', 'true');
  expect(await screen.findByText('Page 1 / 3 · 20 total')).toBeInTheDocument();
  expect(screen.getByLabelText('Rows per page')).toBeInTheDocument();
});

describe('WatchesPage local inspector pagination', () => {
  it('pages downloads locally and stays on the valid page as the list shrinks and grows', async () => {
    let total = 10;
    const events = mockWatchesApi({ getDownloadCount: () => total });
    const client = mountWatches();
    fireEvent.click(await screen.findByRole('button', { name: /监听下载/ }));
    fireEvent.click(await screen.findByText(DOWNLOAD_WATCH.source_link));
    expect(await screen.findByText('下载任务 8')).toBeInTheDocument();
    expect(screen.queryByText('下载任务 9')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByText('下载任务 9')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();

    async function refreshDownloads(count: number) {
      total = count;
      await act(() => client.invalidateQueries({ queryKey: ['watch-download-tasks'] }));
    }
    await refreshDownloads(8);
    expect(await screen.findByText('下载任务 8')).toBeInTheDocument();
    await refreshDownloads(10);
    const summary = await screen.findByText('第 1 / 2 页 · 已加载 10 条');
    expect(summary.parentElement).toHaveClass('flex', 'items-center');
    expect(summary.nextElementSibling).toContainElement(screen.getByRole('button', { name: '下一页' }));
    expect(screen.queryByLabelText('每页显示条数')).not.toBeInTheDocument();
    expect(screen.queryByText('下载任务 9')).not.toBeInTheDocument();
    expect(events).toHaveLength(0);
  });

  it('pages deferred captures locally and starts on the first page after changing tabs', async () => {
    mockWatchesApi();
    mountWatches();
    await screen.findByText(WATCH.source_link);
    fireEvent.click(screen.getByRole('button', { name: '评论区延迟队列' }));
    fireEvent.click(screen.getByText(WATCH.source_link));
    expect(await screen.findByText('#107')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByText('#108')).toBeInTheDocument();
    expect(screen.queryByText('#107')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /活跃监听/ }));
    fireEvent.click(screen.getByRole('button', { name: '评论区延迟队列' }));
    expect(await screen.findByText('#107')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();
  });
});

describe('WatchesPage event scope filtering', () => {
  it('switches between today and all-time via clickable stat buttons and inspector scope toggle', async () => {
    const eventCalls: URL[] = [];
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      const url = new URL(path, 'http://localhost');
      if (url.pathname === '/api/watches') return { watches: [WATCH, DOWNLOAD_WATCH] } as never;
      if (url.pathname === '/api/settings') return { settings: {}, schema: {} } as never;
      if (url.pathname.endsWith('/events')) {
        eventCalls.push(url);
        const isToday = url.searchParams.get('today') === '1';
        const status = url.searchParams.get('status');
        const total = isToday ? (status === 'success' ? 2 : 3) : (status === 'success' ? 15 : 20);
        return {
          total,
          today_only: isToday,
          status_counts: isToday
            ? { all: 3, success: 2, skipped: 1, failure: 0 }
            : { all: 20, success: 15, skipped: 5, failure: 0 },
          events: [{
            id: isToday ? 1 : 2,
            watch_id: WATCH.id,
            status: 'success',
            message: isToday ? '今日事件 #1' : '历史事件 #2',
            created_at: isToday ? '2026-12-22T01:02:03Z' : '2026-12-21T04:05:06Z',
          }],
        } as never;
      }
      throw new Error('Unexpected request: ' + path);
    });

    mountWatches();
    const table = await screen.findByRole('table');
    const todayBtn = within(table).getByRole('button', { name: '今日 3' });
    const allBtn = within(table).getByRole('button', { name: '共 20' });

    fireEvent.click(todayBtn);
    expect(await screen.findByText('今日事件 #1')).toBeInTheDocument();
    expect(todayBtn).toHaveAttribute('aria-pressed', 'true');
    expect(allBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('group', { name: '事件时间范围' })).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: '事件时间范围' })).getByRole('button', { name: '今日' })).toHaveAttribute('aria-pressed', 'true');
    expect(eventCalls.at(-1)?.searchParams.get('today')).toBe('1');
    expect(eventCalls.at(-1)?.searchParams.get('offset')).toBe('0');
    expect(eventCalls.at(-1)?.searchParams.get('status')).toBeNull();
    expect(eventCalls.at(-1)?.searchParams.get('tz_offset')).not.toBeNull();
    expect(screen.queryByText('第 2 / 3 页')).not.toBeInTheDocument();
    expect(screen.getByText(formatClock('2026-12-22T01:02:03Z'))).toBeInTheDocument();

    fireEvent.click(allBtn);
    expect(await screen.findByText('历史事件 #2')).toBeInTheDocument();
    expect(allBtn).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByRole('group', { name: '事件时间范围' })).getByRole('button', { name: '全部时间' })).toHaveAttribute('aria-pressed', 'true');
    expect(eventCalls.at(-1)?.searchParams.get('today')).toBeNull();
    expect(screen.getByText(formatTime('2026-12-21T04:05:06Z'))).toBeInTheDocument();

    // Switching scope in the inspector preserves the active status filter.
    fireEvent.click(within(screen.getByRole('group', { name: '事件时间范围' })).getByRole('button', { name: '今日' }));
    expect(await screen.findByText('今日事件 #1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '成功 2' }));
    expect(await screen.findByText('今日事件 #1')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('group', { name: '事件时间范围' })).getByRole('button', { name: '全部时间' }));
    expect(await screen.findByText('历史事件 #2')).toBeInTheDocument();
    expect(eventCalls.at(-1)?.searchParams.get('today')).toBeNull();
    expect(eventCalls.at(-1)?.searchParams.get('status')).toBe('success');
    expect(eventCalls.at(-1)?.searchParams.get('offset')).toBe('0');
  });

  it('shows today-empty copy in Chinese and English and opens event stream from deferred tab', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      const url = new URL(path, 'http://localhost');
      if (url.pathname === '/api/watches') return { watches: [WATCH] } as never;
      if (url.pathname === '/api/settings') return { settings: {}, schema: {} } as never;
      if (url.pathname.endsWith('/events')) {
        const isToday = url.searchParams.get('today') === '1';
        return {
          total: isToday ? 0 : 1,
          today_only: isToday,
          status_counts: { all: isToday ? 0 : 1, success: isToday ? 0 : 1, skipped: 0, failure: 0 },
          events: isToday ? [] : [{
            id: 9, watch_id: WATCH.id, status: 'success', message: '历史事件', created_at: '2026-12-21T00:00:00Z',
          }],
        } as never;
      }
      if (url.pathname.endsWith('/deferred-comments')) return { captures: [] } as never;
      throw new Error('Unexpected request: ' + path);
    });

    mountWatches();
    fireEvent.click(await screen.findByRole('button', { name: '评论区延迟队列' }));
    const table = await screen.findByRole('table');
    fireEvent.click(within(table).getByRole('button', { name: '今日 3' }));
    expect(await screen.findByText('今日暂无事件记录')).toBeInTheDocument();

    cleanup();
    const englishClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <I18nProvider>
        <LanguageControl />
        <QueryClientProvider client={englishClient}>
          <ToastProvider><WatchesPage sseLive /></ToastProvider>
        </QueryClientProvider>
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Switch test language' }));
    const englishTable = await screen.findByRole('table');
    const todayBtnEn = within(englishTable).getByRole('button', { name: 'Today 3' });
    fireEvent.click(todayBtnEn);
    expect(await screen.findByText('No events today')).toBeInTheDocument();
  });

  it('shows fallback queue button on forward watches and opens live download-fallback progress', async () => {
    const forwardWithFallback = {
      ...WATCH,
      download_queue_count: 1,
      download_completed_count: 2,
    };
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      const url = new URL(path, 'http://localhost');
      if (url.pathname === '/api/watches') return { watches: [forwardWithFallback] } as never;
      if (url.pathname === '/api/settings') return { settings: {}, schema: {} } as never;
      if (url.pathname.endsWith('/events')) {
        return makeEventsResponse(8, 0, 1) as never;
      }
      if (url.pathname.endsWith('/download-tasks')) {
        return {
          watch_id: forwardWithFallback.id,
          counts: { active: 1, completed: 2, failed: 0 },
          tasks: [{
            id: 99,
            status: 'running',
            execution_mode: 'watch_inline',
            display_file_name: 'fallback-clip.mp4',
            source_link: 'https://t.me/example/99',
            completed_items: 0,
            total_items: 1,
            progress_percent: 0,
            updated_at: '2026-12-22T15:45:00Z',
            active_phase: 'downloading',
            active_progress_current: 30 * 1024 * 1024,
            active_progress_total: 100 * 1024 * 1024,
            active_progress_percent: 30,
            active_speed_bps: 2 * 1024 * 1024,
          }],
        } as never;
      }
      throw new Error('Unexpected request: ' + path);
    });

    mountWatches();
    const table = await screen.findByRole('table');
    const fallbackBtn = within(table).getByRole('button', { name: '回退队列 1 · 完成 2' });
    fireEvent.click(fallbackBtn);

    expect(await screen.findByText('fallback-clip.mp4')).toBeInTheDocument();
    expect(screen.getByText(/下载中/)).toBeInTheDocument();
    expect(screen.getByText(/30%/)).toBeInTheDocument();
    expect(screen.getByText(/2\.00 MB\/s/)).toBeInTheDocument();
  });

  it('opens the fallback inspector from a watch with only failed transfers', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      const url = new URL(path, 'http://localhost');
      if (url.pathname === '/api/watches') return { watches: [{ ...WATCH, download_failed_count: 1 }] } as never;
      if (url.pathname === '/api/settings') return { settings: {}, schema: {} } as never;
      if (url.pathname.endsWith('/download-tasks')) {
        return {
          counts: { active: 0, completed: 0, failed: 1 },
          tasks: [{ id: 100, status: 'failure', display_file_name: 'failed-clip.mp4', error_message: 'upload timed out' }],
        } as never;
      }
      throw new Error('Unexpected request: ' + path);
    });

    mountWatches();
    const table = await screen.findByRole('table');
    fireEvent.click(within(table).getByRole('button', { name: '回退失败 1' }));
    expect(await screen.findByText('failed-clip.mp4')).toBeInTheDocument();
    expect(screen.getByText('upload timed out')).toBeInTheDocument();
  });
});
