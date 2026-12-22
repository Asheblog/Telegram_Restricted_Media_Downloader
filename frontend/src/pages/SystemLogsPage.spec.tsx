import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../components/ui';
import { I18nProvider, useI18n } from '../contexts/I18nContext';
import { SystemLogsPage } from './SystemLogsPage';

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
  } as Response;
}

function mockFetch(
  handler: (url: URL, init: RequestInit) => Response | undefined,
) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, 'http://localhost');
    const response = handler(url, init ?? {});
    if (!response) throw new Error(`Unexpected fetch: ${init?.method ?? 'GET'} ${raw}`);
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

function makeLog(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    category: 'archive',
    level: 'INFO',
    stage: 'scan',
    message: `log ${id}`,
    details: null,
    can_retry: false,
    created_at: '2026-12-20T10:00:00+00:00',
    ...overrides,
  };
}

const listCalls: URL[] = [];

beforeEach(() => {
  listCalls.length = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:mock'),
    configurable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(),
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('SystemLogsPage', () => {
  it('requests server pages with offset and reflects total count in pager controls', async () => {
    mockFetch((url) => {
      if (url.pathname !== '/api/system-logs') return undefined;
      listCalls.push(url);
      const offset = Number(url.searchParams.get('offset') ?? '0');
      return jsonResponse({
        logs: [makeLog(offset + 1, { message: `第 ${offset + 1} 条日志` })],
        total: 205,
        limit: 100,
        offset,
        retention_days: 30,
      });
    });

    renderPage(<SystemLogsPage sseLive />);

    await screen.findAllByText('第 1 条日志');
    expect(screen.getByText('第 1–100 条，共 205 条')).toBeInTheDocument();
    expect(new URL(listCalls[0]).searchParams.get('limit')).toBe('100');
    expect(new URL(listCalls[0]).searchParams.get('offset')).toBe('0');

    const previous = screen.getByRole('button', { name: '上一页' });
    const next = screen.getByRole('button', { name: '下一页' });
    expect(previous).toBeDisabled();
    expect(next).toBeEnabled();

    fireEvent.click(next);
    await screen.findAllByText('第 101 条日志');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('100');
    expect(screen.getByText('第 101–200 条，共 205 条')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findAllByText('第 201 条日志');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('200');
    expect(screen.getByText('第 201–205 条，共 205 条')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    await screen.findAllByText('第 101 条日志');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('100');
  });

  it('resets pagination offset whenever level, category, or today filter changes', async () => {
    mockFetch((url) => {
      if (url.pathname !== '/api/system-logs') return undefined;
      listCalls.push(url);
      const offset = Number(url.searchParams.get('offset') ?? '0');
      const level = url.searchParams.get('level');
      const category = url.searchParams.get('category') ?? 'all';
      const today = url.searchParams.get('today') ?? '0';
      if (level === 'error') {
        return jsonResponse({
          logs: [
            makeLog(500 + offset, {
              level: 'error',
              category: 'archive',
              message: `error-${category}-${today}-${offset}`,
            }),
          ],
          total: 205,
          limit: 100,
          offset,
          retention_days: 30,
        });
      }
      if (level === 'warning') {
        return jsonResponse({
          logs: [
            makeLog(400 + offset, {
              level: 'warning',
              category: 'archive',
              message: `warn-${category}-${today}-${offset}`,
            }),
          ],
          total: 50,
          limit: 100,
          offset,
          retention_days: 30,
        });
      }
      return jsonResponse({
        logs: [
          makeLog(1 + offset, { message: `initial-${offset}` }),
          makeLog(2 + offset, { category: 'download', message: `second-${offset}` }),
        ],
        total: 205,
        limit: 100,
        offset,
        retention_days: 30,
      });
    });

    renderPage(<SystemLogsPage sseLive />);
    await screen.findAllByText('initial-0');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findAllByText('initial-100');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('100');

    fireEvent.click(screen.getByRole('button', { name: 'WARN' }));
    await screen.findAllByText('warn-all-0-0');
    expect(listCalls.at(-1)?.searchParams.get('level')).toBe('warning');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('0');

    fireEvent.click(screen.getByRole('button', { name: 'ERROR' }));
    await screen.findAllByText('error-all-0-0');
    expect(listCalls.at(-1)?.searchParams.get('level')).toBe('error');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('0');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findAllByText('error-all-0-100');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('100');

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'archive' } });
    await screen.findAllByText('error-archive-0-0');
    expect(listCalls.at(-1)?.searchParams.get('category')).toBe('archive');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('0');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findAllByText('error-archive-0-100');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('100');

    const todaySwitch = screen
      .getByText('仅今天')
      .closest('label')!
      .querySelector<HTMLElement>('[role="switch"]')!;
    fireEvent.click(todaySwitch);
    await screen.findAllByText('error-archive-1-0');
    expect(listCalls.at(-1)?.searchParams.get('today')).toBe('1');
    expect(listCalls.at(-1)?.searchParams.get('offset')).toBe('0');
  });

  it('exports with the same filters and timezone offset as the list, without pagination', async () => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-480);
    let exportUrl: URL | null = null;
    const fetchMock = mockFetch((url) => {
      if (url.pathname === '/api/system-logs') {
        listCalls.push(url);
        const offset = Number(url.searchParams.get('offset') ?? '0');
        const level = url.searchParams.get('level');
        const category = url.searchParams.get('category') ?? 'all';
        const today = url.searchParams.get('today') ?? '0';
        return jsonResponse({
          logs: [
            makeLog(1 + offset, {
              level: level ?? 'INFO',
              category: 'archive',
              message: `list-${level ?? 'all'}-${category}-${today}-${offset}`,
            }),
            makeLog(2 + offset, { category: 'download', message: 'second category' }),
          ],
          total: 205,
          limit: 100,
          offset,
          retention_days: 30,
        });
      }
      if (url.pathname === '/api/system-logs/export') {
        exportUrl = url;
        return {
          ok: true,
          status: 200,
          blob: async () => new Blob(['exported logs']),
        } as Response;
      }
      return undefined;
    });

    renderPage(<SystemLogsPage sseLive />);
    await screen.findAllByText('list-all-all-0-0');
    expect(new URL(listCalls[0]).searchParams.get('tz_offset')).toBe('-480');

    fireEvent.click(screen.getByRole('button', { name: 'ERROR' }));
    await screen.findAllByText('list-error-all-0-0');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'archive' } });
    await screen.findAllByText('list-error-archive-0-0');
    const todaySwitch = screen
      .getByText('仅今天')
      .closest('label')!
      .querySelector<HTMLElement>('[role="switch"]')!;
    fireEvent.click(todaySwitch);
    await screen.findAllByText('list-error-archive-1-0');

    const listUrl = listCalls.at(-1)!;
    expect(listUrl.searchParams.get('level')).toBe('error');
    expect(listUrl.searchParams.get('category')).toBe('archive');
    expect(listUrl.searchParams.get('today')).toBe('1');
    expect(listUrl.searchParams.get('tz_offset')).toBe('-480');

    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: '下载日志' }));

    await waitFor(() => expect(exportUrl).not.toBeNull());
    const params = exportUrl!.searchParams;
    expect(params.get('level')).toBe('error');
    expect(params.get('category')).toBe('archive');
    expect(params.get('today')).toBe('1');
    expect(params.get('tz_offset')).toBe('-480');
    expect(params.get('limit')).toBeNull();
    expect(params.get('offset')).toBeNull();
    await waitFor(() => expect(anchorClick).toHaveBeenCalled());
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).startsWith('/api/system-logs/export?')),
    ).toBe(true);
  });

  it('shows archive retry only when backend can_retry allows it, in table and detail drawer', async () => {
    const fetchMock = mockFetch((url, init) => {
      if (url.pathname === '/api/system-logs') {
        return jsonResponse({
          logs: [
            makeLog(11, {
              level: 'ERROR',
              category: 'archive',
              stage: 'archive_not_found',
              message: 'retryable archive error',
              can_retry: true,
            }),
            makeLog(12, {
              level: 'ERROR',
              category: 'download',
              stage: 'failed',
              message: 'terminal error',
              can_retry: false,
            }),
          ],
          total: 2,
          limit: 100,
          offset: 0,
          retention_days: 30,
        });
      }
      if (url.pathname === '/api/system-logs/11/retry-archive' && init.method === 'POST') {
        return jsonResponse({ retried: true, log_id: 11 });
      }
      return undefined;
    });

    renderPage(<SystemLogsPage sseLive />);
    await screen.findAllByText('retryable archive error');
    await screen.findAllByText('terminal error');

    const retryButtons = screen.getAllByRole('button', { name: /重试归档/ });
    expect(retryButtons).toHaveLength(1);

    fireEvent.click(screen.getAllByText('terminal error')[0]);
    const terminalDrawer = (await screen.findByRole('heading', { name: '日志详情 #12' })).closest(
      'aside',
    )!;
    expect(within(terminalDrawer).queryByRole('button', { name: /重试归档/ })).toBeNull();
    fireEvent.click(within(terminalDrawer).getByText('关闭'));

    fireEvent.click(screen.getAllByText('retryable archive error')[0]);
    const retryDrawer = (await screen.findByRole('heading', { name: '日志详情 #11' })).closest('aside')!;
    const drawerRetry = within(retryDrawer).getAllByRole('button', { name: /重试归档/ })[0];
    fireEvent.click(drawerRetry);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/system-logs/11/retry-archive',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    expect(await screen.findByText('已触发归档重试')).toBeInTheDocument();
  });

  it('switches log chrome and filters live to English and exposes pressed filter state', async () => {
    mockFetch((url) => {
      if (url.pathname !== '/api/system-logs') return undefined;
      listCalls.push(url);
      return jsonResponse({
        logs: [makeLog(21, { message: 'audit-row', can_retry: true })],
        total: 1,
        limit: 100,
        offset: 0,
      });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider>
          <LanguageToggle />
          <ToastProvider><SystemLogsPage sseLive /></ToastProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    await screen.findAllByText('audit-row');
    expect(screen.getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('switch', { name: 'SSE 实时跟随' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'toggle-test-language' }));
    expect(screen.getByRole('heading', { name: 'System Logs' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('columnheader', { name: 'Time' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Log category' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Today only' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'SSE Auto-follow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy Page' })).toBeInTheDocument();
    expect(screen.getByText('Showing 1–1 of 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry Archive' })).toBeInTheDocument();
    expect(screen.getAllByText('INFO').length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByText('audit-row')[0]);
    expect(screen.getByRole('heading', { name: 'Log Details #21' })).toBeInTheDocument();
    expect(screen.getAllByText('Retry Archive').length).toBeGreaterThan(1);
    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByRole('combobox', { name: 'Log category' }), { target: { value: 'archive' } });
    await waitFor(() => expect(new URL(listCalls.at(-1)!).searchParams.get('category')).toBe('archive'));
  });

  it('shows localized loading and error states for rejected log requests', async () => {
    let rejectLogs!: (error: Error) => void;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      if (String(input).startsWith('/api/system-logs')) {
        return new Promise<Response>((_, reject) => { rejectLogs = reject; });
      }
      return Promise.reject(new Error('unexpected'));
    }));
    renderPage(<SystemLogsPage sseLive />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载系统日志…');
    rejectLogs(new Error('boom'));
    expect(await screen.findByRole('alert')).toHaveTextContent('加载系统日志失败：boom');
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
