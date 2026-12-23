import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { JobOptions, ProviderId } from '@mct/shared';
import { EMPTY_DRAFT, type EngineDraft } from './lib/providerConfig';

export const DEFAULT_OPTIONS: JobOptions = {
  targetLang: 'ko_kr',
  mode: 'missing-only',
  useMemory: true,
  twoPhase: true,
  reviewPass: false,
  batchSize: 40,
  concurrency: 1,
};

interface Persisted {
  providerId: ProviderId | null;
  models: Partial<Record<ProviderId, string>>;
  baseUrls: Partial<Record<ProviderId, string>>;
  options: JobOptions;
  jobId: string | null;
}

const STORAGE_KEY = 'mct.session.v1';

function load(): Persisted {
  const fallback: Persisted = { providerId: null, models: {}, baseUrls: {}, options: DEFAULT_OPTIONS, jobId: null };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    return { ...fallback, ...parsed, options: { ...DEFAULT_OPTIONS, ...parsed.options } };
  } catch {
    return fallback;
  }
}

interface SessionValue {
  providerId: ProviderId | null;
  selectProvider: (id: ProviderId, defaultConcurrency?: number) => void;
  draftFor: (id: ProviderId) => EngineDraft;
  updateDraft: (id: ProviderId, patch: Partial<EngineDraft>) => void;
  options: JobOptions;
  setOptions: (patch: Partial<JobOptions>) => void;
  jobId: string | null;
  setJobId: (id: string | null) => void;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [saved, setSaved] = useState<Persisted>(load);
  // API keys live in memory only. They are never written to localStorage.
  const [keys, setKeys] = useState<Partial<Record<ProviderId, string>>>({});

  const persist = useCallback((updater: (p: Persisted) => Persisted) => {
    setSaved((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* storage may be unavailable; the session still works in memory */
      }
      return next;
    });
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      providerId: saved.providerId,
      selectProvider: (id, defaultConcurrency) =>
        persist((p) => ({
          ...p,
          providerId: id,
          options: defaultConcurrency ? { ...p.options, concurrency: defaultConcurrency } : p.options,
        })),
      draftFor: (id) => ({
        ...EMPTY_DRAFT,
        apiKey: keys[id] ?? '',
        baseUrl: saved.baseUrls[id] ?? '',
        model: saved.models[id] ?? '',
      }),
      updateDraft: (id, patch) => {
        if (patch.apiKey !== undefined) setKeys((k) => ({ ...k, [id]: patch.apiKey }));
        if (patch.model !== undefined) persist((p) => ({ ...p, models: { ...p.models, [id]: patch.model } }));
        if (patch.baseUrl !== undefined) persist((p) => ({ ...p, baseUrls: { ...p.baseUrls, [id]: patch.baseUrl } }));
      },
      options: saved.options,
      setOptions: (patch) => persist((p) => ({ ...p, options: { ...p.options, ...patch } })),
      jobId: saved.jobId,
      setJobId: (jobId) => persist((p) => ({ ...p, jobId })),
    }),
    [saved, keys, persist],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('SessionProvider is missing');
  return v;
}
