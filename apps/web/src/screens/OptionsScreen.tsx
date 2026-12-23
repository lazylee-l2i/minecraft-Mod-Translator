import { useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, errorMessage } from '../api/client';
import { useMods, useProviders } from '../api/queries';
import { useSession } from '../state';
import { buildProviderConfig } from '../lib/providerConfig';
import { nf } from '../lib/format';
import { Notice, ScreenHead } from '../components/ui';

export function OptionsScreen({ onStarted, onBack }: { onStarted: () => void; onBack: () => void }) {
  const session = useSession();
  const { options, setOptions } = session;
  const mods = useMods();
  const providers = useProviders();
  const provider = providers.data?.find((p) => p.id === session.providerId);
  const items = mods.data ?? [];

  const start = useMutation({
    mutationFn: () => {
      if (!provider) throw new Error('엔진을 먼저 골라 주세요.');
      return api.createJob({
        uploadIds: items.map((m) => m.uploadId),
        provider: buildProviderConfig(provider, session.draftFor(provider.id)),
        options,
      });
    },
    onSuccess: ({ jobId }) => {
      session.setJobId(jobId);
      onStarted();
    },
  });

  const total = items.reduce((n, m) => n + m.totalEntries, 0);
  const existing = items.reduce((n, m) => n + Math.round(m.totalEntries * m.existingCoverage), 0);
  const toTranslate = options.mode === 'missing-only' ? total - existing : total;

  const requests = Math.ceil(Math.max(0, toTranslate) / options.batchSize) * (options.reviewPass ? 2 : 1);

  return (
    <section aria-labelledby="screen-title">
      <ScreenHead title="번역 방식을 정하세요" lead="처음이라면 기본값 그대로 시작해도 충분해요." />

      <div className="options-layout">
        <div className="panel">
          <fieldset className="group plain">
            <legend>어떤 문장을 번역할까요?</legend>
            <Radio name="mode" checked={options.mode === 'missing-only'} onChange={() => setOptions({ mode: 'missing-only' })} title="한국어가 없는 문장만" desc="모드에 이미 들어 있는 한국어 번역은 그대로 두고, 빠진 문장만 채워요. 추천" />
            <Radio name="mode" checked={options.mode === 'all'} onChange={() => setOptions({ mode: 'all' })} title="전부 다시 번역" desc="기존 번역도 AI 번역으로 바꿔요. 시간이 더 걸려요." />
          </fieldset>

          <fieldset className="group plain">
            <legend>품질 옵션</legend>
            <Check checked={options.useMemory} onChange={(v) => setOptions({ useMemory: v })} title="방주(번역 기록) 사용" desc="전에 번역한 같은 문장은 AI를 거치지 않고 가져와요. 직접 고친 번역이 가장 먼저 쓰여요." />
            <Check checked={options.twoPhase} onChange={(v) => setOptions({ twoPhase: v })} title="이름 먼저 번역하고 용어 맞추기" desc="아이템·블록 이름을 먼저 번역해 두고, 설명을 번역할 때 같은 이름을 쓰게 해요." />
            <Check checked={options.reviewPass} onChange={(v) => setOptions({ reviewPass: v })} title="번역 후 한 번 더 검수" desc="AI가 결과를 다시 읽고 이상한 곳에 ‘확인 필요’ 표시를 해요. 시간과 사용량이 늘어요." />
          </fieldset>

          <details className="advanced">
            <summary>고급 설정</summary>
            <div className="field-grid">
              <NumberField label="한 번에 보낼 문장 수" hint="너무 크면 AI가 실수하기 쉬워요." value={options.batchSize} min={5} max={200} onChange={(v) => setOptions({ batchSize: v })} />
              <NumberField label="동시에 처리할 요청 수" hint={provider?.kind === 'cli' ? '구독형 도구는 1을 권장해요.' : '값이 크면 빠르지만 요청 한도에 걸릴 수 있어요.'} value={options.concurrency} min={1} max={8} onChange={(v) => setOptions({ concurrency: v })} />
            </div>
          </details>
        </div>

        <aside className="panel summary" aria-label="시작 전 확인">
          <h3>시작 전 확인</h3>
          <dl className="facts">
            <div><dt>엔진</dt><dd>{provider?.label ?? '선택 안 됨'}</dd></div>
            <div><dt>모드</dt><dd>{nf.format(items.length)}개</dd></div>
            <div><dt>번역할 문장</dt><dd>약 {nf.format(Math.max(0, toTranslate))}개</dd></div>
            <div><dt>AI 요청</dt><dd>약 {nf.format(requests)}회</dd></div>
            <div><dt>대상 언어</dt><dd>한국어 (ko_kr)</dd></div>
          </dl>
          <p className="hint">방주에 있거나 겹치는 문장은 AI를 쓰지 않으므로 실제 요청 수는 이보다 적을 수 있어요.</p>
          {requests >= 100 && (
            <Notice tone="warn" title="번역할 양이 많아요">
              {provider?.kind === 'cli' ? '구독 요금제의 사용 한도에 닿을 수 있어요. ' : '사용한 만큼 요금이 나와요. '}
              도중에 멈춰도 번역한 문장은 방주에 남아서, 다시 시작하면 남은 문장부터 이어져요.
            </Notice>
          )}
          {start.isError && <Notice tone="bad" title="번역을 시작하지 못했어요">{errorMessage(start.error)}</Notice>}
          <button className="btn btn-primary btn-wide" disabled={start.isPending || items.length === 0 || !provider} onClick={() => start.mutate()}>
            {start.isPending ? '시작하는 중…' : '번역 시작'}
          </button>
        </aside>
      </div>

      <footer className="screen-foot">
        <button className="btn btn-quiet" onClick={onBack}>이전</button>
        <span />
      </footer>
    </section>
  );
}

function Radio({ name, checked, onChange, title, desc }: { name: string; checked: boolean; onChange: () => void; title: string; desc: string }) {
  return (
    <label className="choice">
      <input type="radio" name={name} checked={checked} onChange={onChange} />
      <span><strong>{title}</strong><span className="desc">{desc}</span></span>
    </label>
  );
}

function Check({ checked, onChange, title, desc }: { checked: boolean; onChange: (v: boolean) => void; title: ReactNode; desc: string }) {
  return (
    <label className="choice">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span><strong>{title}</strong><span className="desc">{desc}</span></span>
    </label>
  );
}

function NumberField({ label, hint, value, min, max, onChange }: { label: string; hint: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n >= min && n <= max) onChange(Math.round(n));
        }}
        onBlur={() => setText(String(value))}
      />
      <span className="hint">{hint} ({min}~{max})</span>
    </label>
  );
}
