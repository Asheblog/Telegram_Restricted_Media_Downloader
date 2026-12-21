import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useLiveEvents } from './useLiveEvents';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('refreshes task and watch detail after changes and after reconnecting', () => {
  let stream!: EventTarget;
  class TestStream extends EventTarget {
    readyState = 1;
    constructor() { super(); stream = this; }
    close() {}
  }
  vi.stubGlobal('EventSource', TestStream);
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  renderHook(() => useLiveEvents(), { wrapper: ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  ) });
  const emit = (type: string) => act(() => { stream.dispatchEvent(new MessageEvent(type, { data: '{}' })); });
  emit('ready');
  invalidate.mockClear();
  emit('change');
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['task-detail'] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['watch-events'] });
  invalidate.mockClear();
  emit('ready');
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['task-detail'] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['watch-events'] });
});
