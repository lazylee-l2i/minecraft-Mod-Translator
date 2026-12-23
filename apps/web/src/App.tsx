import { useCallback, useEffect, useState } from 'react';
import { useMods, useProviders } from './api/queries';
import { useSession } from './state';
import { isEngineReady } from './lib/providerConfig';
import { EngineScreen } from './screens/EngineScreen';
import { ModsScreen } from './screens/ModsScreen';
import { OptionsScreen } from './screens/OptionsScreen';
import { ProgressScreen } from './screens/ProgressScreen';
import { ReviewScreen } from './screens/ReviewScreen';
import { ExportScreen } from './screens/ExportScreen';
import { SettingsScreen } from './screens/SettingsScreen';

const STEPS = [
  { id: 'engine', label: '엔진' },
  { id: 'mods', label: '모드' },
  { id: 'options', label: '옵션' },
  { id: 'progress', label: '진행' },
  { id: 'review', label: '리뷰' },
  { id: 'export', label: '내보내기' },
] as const;

type Route = (typeof STEPS)[number]['id'] | 'settings';
const ROUTES = new Set<string>([...STEPS.map((s) => s.id), 'settings']);

function readRoute(): Route {
  const id = window.location.hash.replace(/^#\/?/, '');
  return ROUTES.has(id) ? (id as Route) : 'engine';
}

function useRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    const on = () => setRoute(readRoute());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const go = useCallback((r: Route) => {
    window.location.hash = `/${r}`;
    setRoute(r);
  }, []);
  return [route, go];
}

export function App() {
  const [route, go] = useRoute();
  const session = useSession();
  const providers = useProviders();
  const mods = useMods();

  const provider = providers.data?.find((p) => p.id === session.providerId);
  const engineReady = isEngineReady(provider, provider ? session.draftFor(provider.id) : undefined);
  const hasMods = (mods.data?.length ?? 0) > 0;
  const hasJob = !!session.jobId;

  const lock: Record<(typeof STEPS)[number]['id'], string | null> = {
    engine: null,
    mods: engineReady ? null : '먼저 엔진을 고르세요',
    options: !engineReady ? '먼저 엔진을 고르세요' : !hasMods ? '먼저 모드를 올리세요' : null,
    progress: hasJob ? null : '번역을 시작하면 열려요',
    review: hasJob ? null : '번역을 시작하면 열려요',
    export: hasJob ? null : '번역을 시작하면 열려요',
  };

  // Move focus to the new screen heading after navigation (keyboard and screen reader users).
  useEffect(() => {
    document.getElementById('screen-title')?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [route]);

  // Locked screens fall back to the nearest reachable one (e.g. a stale bookmark).
  useEffect(() => {
    if (route !== 'settings' && lock[route] && providers.isSuccess && mods.isSuccess) go('engine');
  }, [route, providers.isSuccess, mods.isSuccess, engineReady, hasMods, hasJob]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="app">
      <a className="skip" href="#main">본문으로 건너뛰기</a>
      <aside className="rail"><div className="rail-inner">
        <div className="brand">
          <span className="brand-name">모드 번역기</span>
          <span className="brand-sub">마인크래프트 → 한국어</span>
        </div>
        <nav aria-label="번역 단계">
          <ol className="steps">
            {STEPS.map((s, i) => {
              const locked = lock[s.id];
              const current = route === s.id;
              return (
                <li key={s.id}>
                  <button
                    className={`step${current ? ' is-current' : ''}`}
                    aria-current={current ? 'step' : undefined}
                    aria-disabled={locked ? true : undefined}
                    title={locked ?? undefined}
                    onClick={() => !locked && go(s.id)}
                  >
                    <span className="step-num" aria-hidden="true">{i + 1}</span>
                    <span>{s.label}</span>
                    {locked && <span className="sr-only"> ({locked})</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
        <button className={`step step-settings${route === 'settings' ? ' is-current' : ''}`} aria-current={route === 'settings' ? 'page' : undefined} onClick={() => go('settings')}>
          <span>설정</span>
          <span className="step-sub">스타일 · 용어집 · 방주</span>
        </button>
      </div></aside>

      <main id="main" className="main">
        {route === 'engine' && <EngineScreen onNext={() => go('mods')} />}
        {route === 'mods' && <ModsScreen onBack={() => go('engine')} onNext={() => go('options')} />}
        {route === 'options' && <OptionsScreen onBack={() => go('mods')} onStarted={() => go('progress')} />}
        {route === 'progress' && <ProgressScreen jobId={session.jobId} onReview={() => go('review')} onRestart={() => go(hasMods ? 'options' : 'mods')} />}
        {route === 'review' && <ReviewScreen jobId={session.jobId} onProgress={() => go('progress')} onExport={() => go('export')} onRestart={() => go('options')} />}
        {route === 'export' && <ExportScreen jobId={session.jobId} onReview={() => go('review')} onRestart={() => go('options')} />}
        {route === 'settings' && <SettingsScreen />}
      </main>
    </div>
  );
}
