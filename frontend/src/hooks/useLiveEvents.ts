import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

export type SseStatus = 'live' | 'reconnecting' | 'paused' | 'off';

const LIVE_QUERY_KEYS = [
  'tasks', 'task-detail', 'operations', 'statistics',
  'watches', 'watch-events', 'watch-download-tasks', 'watch-deferred',
  'media-scan', 'media-scan-failed', 'system-logs', 'download-records',
  'cleanup-logs', 'archive-author-job',
];

export function useLiveEvents(enabled = true): {
  status: SseStatus;
  version: string | null;
} {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SseStatus>('reconnecting');
  const [version, setVersion] = useState<string | null>(null);
  const supported = typeof EventSource !== 'undefined';

  useEffect(() => {
    if (!enabled || !supported) return;

    let closed = false;
    const es = new EventSource('/api/events');
    setStatus('reconnecting');

    function refreshLiveQueries() {
      for (const key of LIVE_QUERY_KEYS) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    }

    es.addEventListener('ready', (ev) => {
      if (closed) return;
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { version?: string };
        if (data.version) setVersion(data.version);
      } catch {
        // Invalid event data does not carry a version.
      }
      setStatus(document.hidden ? 'paused' : 'live');
      // The server does not replay changes made while the stream was offline.
      refreshLiveQueries();
    });

    es.addEventListener('change', () => {
      if (!closed) refreshLiveQueries();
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
    };
  }, [enabled, supported, queryClient]);

  return { status: enabled && supported ? status : 'off', version };
}
