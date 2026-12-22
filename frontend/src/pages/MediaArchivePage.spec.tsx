import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../components/ui';
import { I18nProvider, useI18n } from '../contexts/I18nContext';
import { MediaArchivePage } from './MediaArchivePage';

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
  } as Response;
}

function renderPage(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <ToastProvider>{ui}</ToastProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

function LanguageToggle() {
  const { toggleLang } = useI18n();
  return <button onClick={toggleLang}>toggle-test-language</button>;
}

const scanResponse = {
  transfer_items: {
    items: [
      {
        item_id: 1,
        task_id: 10,
        file_name: 'failed-video.mp4',
        file_size: 2048,
        local_path: '/downloads/failed-video.mp4',
        status: 'failure',
        error_message: 'download blocked',
        source_link: 'https://t.me/demo/1',
        file_exists: true,
        paths: ['/downloads/failed-video.mp4'],
      },
    ],
    total_count: 1,
    total_size: 2048,
  },
  orphan_files: {
    files: [{ path: '/downloads/orphan.mp4', size: 1024 }],
    total_count: 1,
    total_size: 1024,
  },
  total_count: 1,
  total_size: 2048,
  retention_days: 7,
};

const channelsResponse = { channels: ['demo-channel'] };

const planResponse = {
  job_id: 'job-1',
  channel_folder: 'demo-channel',
  summary: { executable: 1, move: 1, needs_confirm: 0, needs_review: 0 },
  items: [
    {
      message_id: 77,
      from_relative: 'demo-channel/old/video.mp4',
      to_relative: 'demo-channel/Author/video.mp4',
      author: 'Author',
      action: 'move',
      confidence: 'high',
      resolution_method: 'tag',
      matched_tag: 'author',
    },
  ],
  total: 1,
  offset: 0,
  limit: 50,
  bucket: 'executable',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('MediaArchivePage', () => {
  it('shows localized scan loading and error states, then switches media chrome and labels live', async () => {
    let rejectScan!: (error: Error) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/media/scan')) {
          return new Promise<Response>((_, reject) => {
            rejectScan = reject;
          });
        }
        if (url === '/api/media/cleanup-logs') return Promise.resolve(jsonResponse({ logs: [] }));
        return Promise.reject(new Error('unexpected'));
      }),
    );
    renderPage(
      <>
        <LanguageToggle />
        <MediaArchivePage />
      </>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('正在扫描…');
    rejectScan(new Error('scan failed'));
    expect(await screen.findByRole('alert')).toHaveTextContent('扫描失败：scan failed');

    fireEvent.click(screen.getByRole('button', { name: 'toggle-test-language' }));
    expect(screen.getByRole('heading', { name: 'Media & Archive' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Scan failed: scan failed');
    expect(screen.getByRole('button', { name: 'Retry Scan' })).toBeInTheDocument();
  });

  it('localizes media items, selection labels, cleanup modal and records tab in English', async () => {
    const mock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/media/scan')) return jsonResponse(scanResponse);
      if (url === '/api/media/cleanup-logs') return jsonResponse({ logs: [] });
      if (url.startsWith('/api/download-records')) {
        return jsonResponse({
          records: [
            {
              id: 1,
              source_message_id: 77,
              file_name: 'saved.mp4',
              local_path: '/downloads/saved.mp4',
              file_size: 512,
              source_chat_id: '12345',
              updated_at: '2026-12-20T10:00:00+00:00',
            },
          ],
          total: 1,
          limit: 50,
          offset: 0,
        });
      }
      throw new Error('Unexpected fetch: ' + url);
    });
    vi.stubGlobal('fetch', mock);

    renderPage(
      <>
        <LanguageToggle />
        <MediaArchivePage />
      </>,
    );
    await screen.findByText('failed-video.mp4');
    expect(screen.getByRole('checkbox', { name: '选择文件 failed-video.mp4' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '选择遗留文件 /downloads/orphan.mp4' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'toggle-test-language' }));
    expect(screen.getByRole('heading', { name: 'Media & Archive' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Scan Media' })).toBeInTheDocument();
    expect(screen.getByText('Failure reason: download blocked')).toBeInTheDocument();
    expect(screen.getByText(/Orphan files \(1 files/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select file failed-video.mp4' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select file failed-video.mp4' }));
    expect(screen.getAllByText('1 selected').length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'Clean Selected (1)' })[0]);
    expect(screen.getByRole('heading', { name: 'Confirm Local File Cleanup' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm Cleanup (1)' })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).at(-1)!);

    fireEvent.click(screen.getByRole('button', { name: 'Download Records' }));
    expect(await screen.findByText('Download records (1)')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Message ID' })).toBeInTheDocument();
    expect(screen.getByText('saved.mp4')).toBeInTheDocument();
  });

  it('localizes archive plan, bucket/action labels and migration confirmation in English', async () => {
    const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/media/scan')) return jsonResponse(scanResponse);
      if (url === '/api/archive/author-channels') return jsonResponse(channelsResponse);
      if (url.startsWith('/api/archive/author-job')) {
        return jsonResponse({
          id: null,
          kind: '',
          status: null,
          current: 0,
          total: 0,
          percent: 0,
          message: '',
          error: null,
        });
      }
      if (url.startsWith('/api/archive/author-plan-moves')) return jsonResponse(planResponse);
      if (url === '/api/archive/author-reorganize' && init?.method === 'POST') {
        return jsonResponse({ id: 'job-2', status: 'running', current: 0, total: 1, percent: 0, message: '', error: null });
      }
      throw new Error('Unexpected fetch: ' + url);
    });
    vi.stubGlobal('fetch', mock);

    renderPage(
      <>
        <LanguageToggle />
        <MediaArchivePage initialTab="archive" />
      </>,
    );
    await screen.findByRole('option', { name: 'demo-channel' });
    fireEvent.click(screen.getByRole('button', { name: 'toggle-test-language' }));
    expect(screen.getByRole('combobox', { name: 'Select channel folder' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Scan Cloud Directory' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolve Authors Again' })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Select channel folder' }), {
      target: { value: 'demo-channel' },
    });
    expect(await screen.findByText('Author')).toBeInTheDocument();
    expect(screen.getByText('Migration Plan Preview')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Detected Author' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Executable/ })).toBeInTheDocument();
    expect(screen.getByText('Move')).toBeInTheDocument();

    const runButton = screen.getByRole('button', { name: 'Run Migration (1)' });
    fireEvent.click(runButton);
    expect(screen.getByRole('heading', { name: 'Confirm Author Archive Migration' })).toBeInTheDocument();
    const confirmButton = screen.getByRole('button', { name: 'Confirm Migration (1)' });
    expect(confirmButton).toBeInTheDocument();
    fireEvent.click(confirmButton);
    await waitFor(() => {
      expect(mock.mock.calls.some(([url, init]) => String(url) === '/api/archive/author-reorganize' && init?.method === 'POST')).toBe(true);
    });
  });
});
