import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '../App';
import { SessionProvider } from '../state';
import { api } from '../api/client';
import { installMock, mockConfig, resetMock } from '../api/mock';

export function setupMock() {
  installMock();
  resetMock();
  mockConfig.tickMs = 5;
  mockConfig.step = 100_000;
}

export function renderApp(hash = '', staleTime = 0) {
  window.location.hash = hash;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  return render(
    <QueryClientProvider client={client}>
      <SessionProvider>
        <App />
      </SessionProvider>
    </QueryClientProvider>,
  );
}

/** Uploads a mod, runs a job to completion on the mock server and remembers it in the session. */
export async function seedFinishedJob(): Promise<string> {
  const { mods } = await api.uploadMods([new File(['x'], 'alpha-craft.jar')]);
  const { jobId } = await api.createJob({
    uploadIds: mods.map((m) => m.uploadId),
    provider: { id: 'mock' },
    options: { targetLang: 'ko_kr', mode: 'all', useMemory: true, twoPhase: true, reviewPass: false, batchSize: 40, concurrency: 1 },
  });
  for (let i = 0; i < 200; i++) {
    if ((await api.job(jobId)).status === 'completed') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  localStorage.setItem('mct.session.v1', JSON.stringify({ providerId: 'claude-cli', jobId }));
  return jobId;
}
