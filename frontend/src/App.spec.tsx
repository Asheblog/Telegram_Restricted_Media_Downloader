import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { api } from './api/client';
import { ToastProvider } from './components/ui';

const setup = (step: string) => ({
  ready: step !== 'api', wizard_active: step !== 'done', current_step: step,
  steps: { api: { done: step !== 'api' }, telegram: { done: step !== 'api' },
    rclone: { done: step === 'done', remote: 'archive-existing' }, bot: { done: step === 'done' } },
});

function mount(path = '/') {
  window.history.replaceState({}, '', path);
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider><App /></ToastProvider></QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('首次打开控制台', () => {
  it('等待初始化状态，不提前读任务；按服务端步骤显示向导', async () => {
    let resolveStatus!: (value: unknown) => void;
    const get = vi.spyOn(api, 'get').mockImplementation((path) => path === '/api/setup/status'
      ? new Promise(resolve => { resolveStatus = resolve; }) : Promise.resolve({} as never));
    mount();
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/api/setup/status']);
    await act(async () => resolveStatus(setup('api')));
    expect(await screen.findByRole('heading', { name: 'Telegram API 凭证' })).toBeInTheDocument();
  });

  it('已授权 Telegram 仍能完成 rclone 初始化，探测失败不提示成功', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path) => (path === '/api/setup/status' ? setup('rclone') : {}) as never);
    const post = vi.spyOn(api, 'post').mockResolvedValue({ probe: { ok: false, message: 'Remote 不可读' }, status: setup('rclone') });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /验证.*已有|已有.*验证/ }));
    expect(await screen.findByText('Remote 不可读')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/api/setup/rclone/test', { remote: 'archive-existing' });
  });

  it('验证已有 Remote 并跳过 Bot 后才加载业务页面', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (path) => ({
      '/api/setup/status': setup('rclone'), '/api/tasks': { tasks: [] },
      '/api/media/scan?items_limit=50&orphans_limit=1': { transfer_items: { items: [] } },
    }[path] ?? {}) as never);
    const post = vi.spyOn(api, 'post')
      .mockResolvedValueOnce({ probe: { ok: true }, status: setup('bot') })
      .mockResolvedValueOnce(setup('done'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /验证.*已有|已有.*验证/ }));
    const skip = await screen.findByRole('button', { name: '跳过此步' });
    expect(get).not.toHaveBeenCalledWith('/api/tasks');
    fireEvent.click(skip);
    expect(await screen.findByRole('heading', { name: '工作台概览' })).toBeInTheDocument();
    expect(post).toHaveBeenLastCalledWith('/api/setup/bot/skip', {});
    expect(get).toHaveBeenCalledWith('/api/tasks');
  });
});
