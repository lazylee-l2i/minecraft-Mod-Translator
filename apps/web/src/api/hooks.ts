import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { JobEvent, JobState } from '@mct/shared';
import { api } from './client';
import { applyJobEvent, isFinished } from '../lib/jobEvents';

export type Connection = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface LogLine {
  level: 'info' | 'warn' | 'error';
  message: string;
  at: string;
}

/**
 * Live job state over SSE. The first `state` event after every (re)connect restores the full
 * state, so a dropped connection needs no extra bookkeeping.
 */
export function useJobStream(jobId: string | null) {
  const [state, setState] = useState<JobState | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [error, setError] = useState<string | null>(null);
  const finished = useRef(false);
  const qc = useQueryClient();

  useEffect(() => {
    if (!jobId) return;
    finished.current = false;
    setState(null);
    setLogs([]);
    setError(null);
    setConnection('connecting');

    let cancelled = false;
    api
      .job(jobId)
      .then((s) => {
        if (cancelled) return;
        setState((prev) => prev ?? s);
        setLogs((prev) => (prev.length ? prev : (s.recentLogs ?? []).map((l) => ({ level: l.level, message: l.message, at: l.at }))));
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : '작업 상태를 불러오지 못했어요.'));

    const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
    es.onopen = () => setConnection('open');
    es.onerror = () => {
      if (!finished.current) setConnection('reconnecting');
    };
    es.onmessage = (msg: MessageEvent<string>) => {
      let event: JobEvent;
      try {
        event = JSON.parse(msg.data) as JobEvent;
      } catch {
        return;
      }
      setConnection('open');
      if (event.type === 'log') {
        setLogs((prev) => [...prev.slice(-299), { level: event.level, message: event.message, at: event.at }]);
        return;
      }
      if (event.type === 'state' || event.type === 'done') {
        const recent = event.state.recentLogs;
        if (recent) setLogs(recent.map((l) => ({ level: l.level, message: l.message, at: l.at })));
      }
      if (event.type === 'state' || event.type === 'done') {
        // Other screens (review, export) read the same job through react-query; keep them fresh.
        qc.setQueryData(['job', jobId], event.state);
        void qc.invalidateQueries({ queryKey: ['entries', jobId] });
      }
      setState((prev) => applyJobEvent(prev, event));
      if (event.type === 'done' || (event.type === 'state' && isFinished(event.state.status))) {
        finished.current = true;
        setConnection('closed');
        es.close();
      }
    };
    return () => {
      cancelled = true;
      es.close();
    };
  }, [jobId, qc]);

  return { state, logs, connection, error, setState };
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
