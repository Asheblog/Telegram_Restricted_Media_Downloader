import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WatchesPage } from './WatchesPage';
import { api } from '../api/client';
import { ToastProvider } from '../components/ui';

const WATCH = {
  id: 'forward:https://t.me/chengdudiyi8->https://t.me/pikpak_bot',
  type: 'forward',
  source_link: 'https://t.me/chengdudiyi8',
  target_link: 'https://t.me/pikpak_bot',
  status: 'running',
  today_count: 3,
  event_count: 20,
};

function makeEventsResponse(limit: number, offset: number, total = 20) {
  return {
    watch_id: WATCH.id,
    total,
    limit,
    offset,
    status_counts: { all: 20, success: 15, skipped: 5, failure: 0 },
    events: Array.from({ length: Math.min(limit, Math.max(0, total - offset)) }, (_, idx) => ({
      id: offset + idx + 1,
      watch_id: WATCH.id,
      status: 'success',
      message: `转发成功 #${offset + idx + 1}`,
      created_at: '2026-12-22T01:00:00Z',
    })),
  };
}

function mountWatches() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <WatchesPage sseLive />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('WatchesPage event stream pagination', () => {
  it('requests 8 events per page by default, paginates, resets offset on filter, and supports page-size change', async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      requestedUrls.push(path);
      if (path.startsWith('/api/watches?') || path === '/api/watches') {
        return { watches: [WATCH] } as never;
      }
      if (path === '/api/settings') {
        return {
          settings: {},
          schema: {},
          settings_model: { options: { message_filter_media_types: [] } },
        } as never;
      }
      if (path.includes('/events?')) {
        const url = new URL(`http://localhost${path}`);
        const limit = Number(url.searchParams.get('limit') ?? '8');
        const offset = Number(url.searchParams.get('offset') ?? '0');
        const status = url.searchParams.get('status');
        const total = status === 'success' ? 15 : 20;
        return makeEventsResponse(limit, offset, total) as never;
      }
      return {} as never;
    });

    mountWatches();

    const watchRow = await screen.findByText('https://t.me/chengdudiyi8');
    fireEvent.click(watchRow);

    expect(await screen.findByText('第 1 / 3 页 · 共 20 条')).toBeInTheDocument();
    const eventCalls = () => requestedUrls.filter((u) => u.includes('/events?'));
    expect(eventCalls().at(-1)).toContain('limit=8');
    expect(eventCalls().at(-1)).toContain('offset=0');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('第 2 / 3 页 · 共 20 条')).toBeInTheDocument();
    expect(eventCalls().at(-1)).toContain('limit=8');
    expect(eventCalls().at(-1)).toContain('offset=8');

    fireEvent.click(screen.getByRole('button', { name: /^成功 15$/ }));
    expect(await screen.findByText('第 1 / 2 页 · 共 15 条')).toBeInTheDocument();
    expect(eventCalls().at(-1)).toContain('offset=0');
    expect(eventCalls().at(-1)).toContain('status=success');

    fireEvent.change(screen.getByLabelText('每页显示条数'), { target: { value: '5' } });
    await waitFor(() => {
      expect(eventCalls().at(-1)).toContain('limit=5');
      expect(eventCalls().at(-1)).toContain('offset=0');
      expect(eventCalls().at(-1)).toContain('status=success');
    });
  });
});
