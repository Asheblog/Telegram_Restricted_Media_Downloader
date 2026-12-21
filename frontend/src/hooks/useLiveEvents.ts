import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

export type SseStatus = 'live' | 'reconnecting' | 'paused' | 'off';

export interface LiveEventPayload {
  version?: string;
  sse?: boolean;
  tasks?: number;
  watches?: number;
  logs?: number;
  ts?: number;
}

export function useLiveEvents(enabled = true, follow = true): {
  status: SseStatus;
  lastEvent: LiveEventPayload | null;
  version: string | null;
  changeTick: number;
} {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SseStatus>(enabled && follow ? 'reconnecting' : 'off');
  const [lastEvent, setLastEvent] = useState<LiveEventPayload | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [changeTick, setChangeTick] = useState(0);
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    if (!enabled || !follow || typeof EventSource === 'undefined') {
      setStatus(enabled ? 'off' : 'off');
      return;
    }

    let closed = false;
    const es = new EventSource('/api/events');
    esRef.current = es;
    setStatus('reconnecting');

    es.addEventListener('ready', (ev) => {
      if (closed) return;
      try {
        const data = JSON.parse((ev as MessageEvent).data) as LiveEventPayload;
        setLastEvent(data);
        if (data.version) setVersion(data.version);
        setStatus(document.hidden ? 'paused' : 'live');
      } catch {
        setStatus('live');
      }
    });

    es.addEventListener('change', (ev) => {
      if (closed) return;
      try {
        const data = JSON.parse((ev as MessageEvent).data) as LiveEventPayload;
        setLastEvent(data);
      } catch {
        // ignore malformed payload
      }
      setChangeTick((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
      void queryClient.invalidateQueries({ queryKey: ['statistics'] });
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
      void queryClient.invalidateQueries({ queryKey: ['media-scan'] });
      void queryClient.invalidateQueries({ queryKey: ['system-logs'] });
      void queryClient.invalidateQueries({ queryKey: ['archive-author'] });
    });

    es.onopen = () => {
      if (!closed) setStatus(document.hidden ? 'paused' : 'live');
    };

    es.onerror = () => {
      if (!closed) setStatus('reconnecting');
    };

    const onVisibility = () => {
      if (!closed) {
        setStatus(es.readyState === EventSource.OPEN ? (document.hidden ? 'paused' : 'live') : 'reconnecting');
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      es.close();
      esRef.current = null;
    };
  }, [enabled, follow, queryClient]);

  return { status, lastEvent, version, changeTick };
}
