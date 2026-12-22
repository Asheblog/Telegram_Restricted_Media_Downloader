import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../components/ui';
import { I18nProvider, useI18n } from '../contexts/I18nContext';
import type { PikPakAccountsResponse, SettingsPayload } from '../api/types';
import { SettingsPage } from './SettingsPage';

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
  } as Response;
}

function mockFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response> | undefined) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const response = await handler(url, init ?? {});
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

const accountsResponse: PikPakAccountsResponse = {
  accounts: [],
  active: '',
  limit: 5,
  remotes: [],
  rclone_error: '',
};

const settingsResponse: SettingsPayload = {
  settings: {
    user: {
      save_directory: '/downloads',
      temp_directory: '/tmp/trmd',
      session_directory: '/sessions',
      shutdown: false,
      max_tasks: { download: 3, upload: 2 },
    },
    global: {
      upload: { delete: false, download_upload: false },
      deep_link: {
        timeout_seconds: 30,
        min_interval_seconds: 2,
        settle_seconds: 5,
        max_pages: 3,
        bot_whitelist: [],
      },
    },
  },
  schema: {},
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('SettingsPage', () => {
  it('shows localized loading and retryable error states', async () => {
    let rejectSettings!: (error: Error) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input) === '/api/setup/rclone/accounts') return Promise.resolve(jsonResponse(accountsResponse));
        if (String(input) === '/api/settings') {
          return new Promise<Response>((_, reject) => {
            rejectSettings = reject;
          });
        }
        return Promise.reject(new Error('unexpected'));
      }),
    );
    renderPage(
      <>
        <LanguageToggle />
        <SettingsPage />
      </>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('正在加载设置…');
    rejectSettings(new Error('network down'));
    expect(await screen.findByRole('alert')).toHaveTextContent('加载设置失败：network down');

    fireEvent.click(screen.getByRole('button', { name: 'toggle-test-language' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to load settings: network down');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('switches settings groups, labels and unsaved bar live to English', async () => {
    const mock = mockFetch((url, init) => {
      if (url === '/api/setup/rclone/accounts') return jsonResponse(accountsResponse);
      if (url === '/api/settings' && init.method === 'PATCH') return jsonResponse(settingsResponse);
      if (url === '/api/settings') return jsonResponse(settingsResponse);
      return undefined;
    });
    renderPage(
      <>
        <LanguageToggle />
        <SettingsPage />
      </>,
    );
    const saveDir = await screen.findByLabelText('保存目录');
    expect(screen.getByRole('switch', { name: '退出后关机' })).toBeInTheDocument();
    fireEvent.change(saveDir, { target: { value: '/new-downloads' } });
    expect(screen.getByText('已修改 1 项配置（未保存）')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'toggle-test-language' }));
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByLabelText('Save Directory')).toHaveValue('/new-downloads');
    expect(screen.getByRole('switch', { name: 'Power off after exit' })).toBeInTheDocument();
    expect(screen.getByText('1 configuration change(s) not saved')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Concurrency & Deep Link' }));
    expect(screen.getByLabelText('Max concurrent downloads')).toBeInTheDocument();
    expect(screen.getByLabelText('Resolve timeout (seconds)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'PikPak Accounts & Archive' }));
    expect(screen.getByRole('switch', { name: 'Archive PikPak media by source channel' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email or phone number')).toBeInTheDocument();
    expect(screen.getByLabelText('PikPak password')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Message Filters' }));
    expect(screen.getByRole('switch', { name: 'Enable message filtering' })).toBeInTheDocument();
    expect(screen.getByLabelText('Start date')).toBeInTheDocument();
    expect(screen.getByLabelText('Keyword blocklist (comma or newline separated)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Credentials & Backup' }));
    expect(screen.getByLabelText('Bot Token (optional)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export Forward Watches JSON' })).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Save Settings' })[0]);
    await waitFor(() => {
      const patchCall = mock.mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(patchCall?.[0]).toBe('/api/settings');
    });
  });
});
