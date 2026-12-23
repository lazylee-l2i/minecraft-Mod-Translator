import { useId, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { ProviderStatus, ProviderTestResult } from '@mct/shared';
import { api, errorMessage } from '../api/client';
import { useProviders } from '../api/queries';
import { useSession } from '../state';
import { buildProviderConfig, isEngineReady } from '../lib/providerConfig';
import { Badge, Notice, ScreenHead, Spinner, Sample } from '../components/ui';

export function EngineScreen({ onNext }: { onNext: () => void }) {
  const providers = useProviders();
  const session = useSession();
  const list = providers.data ?? [];
  const cli = list.filter((p) => p.kind === 'cli');
  const apis = list.filter((p) => p.kind === 'api');
  const recommended = cli.find((p) => p.available)?.id;
  const selected = list.find((p) => p.id === session.providerId);
  const ready = isEngineReady(selected, selected ? session.draftFor(selected.id) : undefined);

  return (
    <section aria-labelledby="screen-title">
      <ScreenHead
        title="번역에 쓸 AI를 고르세요"
        lead="구독 중인 AI 도구가 이미 설치되어 있다면 그대로 쓰는 편이 가장 간단해요. 없으면 API 키로도 번역할 수 있어요."
      />

      {providers.isPending && <Spinner label="내 컴퓨터에서 설치된 AI 도구를 찾는 중이에요" />}
      {providers.isError && (
        <Notice
          tone="bad"
          title="엔진 목록을 불러오지 못했어요"
          action={<button className="btn" onClick={() => providers.refetch()}>다시 시도</button>}
        >
          {errorMessage(providers.error)}
        </Notice>
      )}

      {providers.isSuccess && (
        <div className="engine-layout">
          <div className="engine-list">
            <fieldset className="group">
              <legend>
                구독형 도구 <span className="muted">내 컴퓨터에 설치된 프로그램</span>
              </legend>
              {cli.map((p) => (
                <EngineOption key={p.id} p={p} recommended={p.id === recommended} />
              ))}
            </fieldset>
            <fieldset className="group">
              <legend>
                API 엔진 <span className="muted">API 키로 사용량만큼 결제</span>
              </legend>
              {apis.map((p) => (
                <EngineOption key={p.id} p={p} recommended={false} />
              ))}
            </fieldset>
            <div>
              <button className="btn btn-quiet" onClick={() => providers.refetch()} disabled={providers.isFetching}>
                {providers.isFetching ? '다시 확인하는 중…' : '설치 상태 다시 확인'}
              </button>
            </div>
          </div>

          <div className="engine-detail">
            {selected ? <EngineConfig key={selected.id} p={selected} /> : <EngineHint hasCli={!!recommended} />}
          </div>
        </div>
      )}

      <footer className="screen-foot">
        <span className="muted">{selected ? (ready ? `${selected.label}로 번역해요.` : '이 엔진은 아직 쓸 수 없어요.') : '엔진을 고르면 다음으로 갈 수 있어요.'}</span>
        <button className="btn btn-primary" disabled={!ready} onClick={onNext}>
          다음: 모드 올리기
        </button>
      </footer>
    </section>
  );
}

function EngineHint({ hasCli }: { hasCli: boolean }) {
  return (
    <div className="empty">
      <h3>왼쪽에서 엔진을 골라 주세요</h3>
      <p>{hasCli ? '“추천” 표시가 있는 도구는 내 컴퓨터에서 바로 쓸 수 있어요.' : '설치된 구독형 도구가 없어요. API 엔진을 고르거나 도구를 설치해 주세요.'}</p>
    </div>
  );
}

function EngineOption({ p, recommended }: { p: ProviderStatus; recommended: boolean }) {
  const session = useSession();
  const checked = session.providerId === p.id;
  const descId = useId();
  const disabled = !p.available;
  return (
    <label className={`engine-option${checked ? ' is-selected' : ''}${disabled ? ' is-unavailable' : ''}`}>
      <input
        type="radio"
        name="engine"
        value={p.id}
        checked={checked}
        disabled={disabled}
        aria-describedby={descId}
        onChange={() => session.selectProvider(p.id, p.defaultConcurrency)}
      />
      <span className="engine-body">
        <span className="engine-title">
          <strong>{p.label}</strong>
          {recommended && <Badge tone="good">추천</Badge>}
          {p.kind === 'cli' &&
            (p.available ? <Badge tone="good">설치됨{p.version ? ` · ${p.version}` : ''}</Badge> : <Badge tone="warn">설치 안 됨</Badge>)}
          {p.kind === 'api' && p.hasEnvApiKey && <Badge tone="info">키 감지됨</Badge>}
        </span>
        <span className="engine-desc" id={descId}>
          {disabled ? (p.detail ?? '지금은 사용할 수 없어요.') : p.detail ?? describe(p)}
        </span>
      </span>
    </label>
  );
}

function describe(p: ProviderStatus): string {
  if (p.kind === 'cli') return '구독 사용량을 사용합니다. 별도 결제나 키 입력이 필요 없어요.';
  if (!p.needsApiKey) return '키 없이 내 컴퓨터에서 실행해요.';
  return 'API 키가 필요해요.';
}

function EngineConfig({ p }: { p: ProviderStatus }) {
  const session = useSession();
  const draft = session.draftFor(p.id);
  const keyId = useId();
  const urlId = useId();
  const modelId = useId();
  const listId = useId();
  const [models, setModels] = useState<string[]>([]);
  const [result, setResult] = useState<ProviderTestResult | null>(null);
  const config = buildProviderConfig(p, draft);

  const loadModels = useMutation({
    mutationFn: () => api.models(config),
    onSuccess: (r) => setModels(r.models),
  });
  const test = useMutation({
    mutationFn: () => api.testProvider(config),
    onMutate: () => setResult(null),
    onSuccess: setResult,
  });

  const missingKey = p.needsApiKey && !draft.apiKey.trim() && !p.hasEnvApiKey;

  return (
    <div className="panel" aria-live="polite">
      <h3>{p.label} 설정</h3>

      {p.kind === 'cli' ? (
        <Notice tone="info">구독 사용량을 사용합니다. 번역량이 많으면 구독의 사용 한도를 빨리 쓸 수 있어서, 한 번에 하나씩 천천히 번역해요.</Notice>
      ) : (
        <>
          {p.needsApiKey && (
            <div className="field">
              <label htmlFor={keyId}>API 키</label>
              <input
                id={keyId}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={draft.apiKey}
                placeholder={p.hasEnvApiKey ? '환경변수의 키를 쓰고 있어요 (비워 두어도 돼요)' : 'sk-…'}
                onChange={(e) => session.updateDraft(p.id, { apiKey: e.target.value })}
              />
              <p className="hint">키는 파일에 저장하지 않아요. 이 브라우저 탭과 번역기 서버의 메모리에만 있다가, 탭을 닫거나 서버를 끄면 사라져요.</p>
            </div>
          )}
          {p.supportsBaseUrl && (
            <div className="field">
              <label htmlFor={urlId}>서버 주소 <span className="muted">(선택)</span></label>
              <input
                id={urlId}
                type="url"
                inputMode="url"
                value={draft.baseUrl}
                placeholder={p.id === 'ollama' ? 'http://127.0.0.1:11434' : '기본 주소를 쓰려면 비워 두세요'}
                onChange={(e) => session.updateDraft(p.id, { baseUrl: e.target.value })}
              />
            </div>
          )}
        </>
      )}

      <div className="field">
        <label htmlFor={modelId}>
          모델 {p.kind === 'cli' && <span className="muted">(비우면 도구의 기본 모델)</span>}
        </label>
        <div className="row">
          <input
            id={modelId}
            list={listId}
            value={draft.model}
            placeholder={p.defaultModel ?? '모델 이름'}
            spellCheck={false}
            onChange={(e) => session.updateDraft(p.id, { model: e.target.value })}
          />
          <datalist id={listId}>
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <button className="btn" disabled={loadModels.isPending || missingKey} onClick={() => loadModels.mutate()}>
            {loadModels.isPending ? '불러오는 중…' : '모델 목록 불러오기'}
          </button>
        </div>
        {loadModels.isError && <p className="error-text" role="alert">{errorMessage(loadModels.error)}</p>}
        {loadModels.isSuccess && (
          <p className="hint">
            {models.length ? `모델 ${models.length}개를 찾았어요. 입력칸을 눌러 고르세요.` : '불러온 모델이 없어요. 이름을 직접 입력해 주세요.'}
          </p>
        )}
      </div>

      <div className="field">
        <div className="row">
          <button className="btn" disabled={test.isPending || missingKey} onClick={() => test.mutate()}>
            {test.isPending ? '확인하는 중…' : '연결 테스트'}
          </button>
          {missingKey && <span className="hint">API 키를 입력하면 테스트할 수 있어요.</span>}
        </div>
        {test.isError && <Notice tone="bad" title="테스트하지 못했어요">{errorMessage(test.error)}</Notice>}
        {result && (
          <Notice tone={result.ok ? 'good' : 'bad'} title={result.ok ? `연결됐어요 (${(result.latencyMs / 1000).toFixed(1)}초)` : '연결에 실패했어요'}>
            {result.ok && result.sample ? <Sample source={result.sample.source} target={result.sample.target} /> : result.message}
          </Notice>
        )}
      </div>
    </div>
  );
}
