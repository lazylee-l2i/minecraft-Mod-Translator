import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { JobPhase, JobState } from '@mct/shared';
import { api, errorMessage } from '../api/client';
import { useJobStream } from '../api/hooks';
import { useProviders } from '../api/queries';
import { isFinished, overallProgress } from '../lib/jobEvents';
import { nf, PHASE_LABEL, STATUS_LABEL } from '../lib/format';
import { Badge, EmptyState, Notice, ProgressBar, ScreenHead, Spinner } from '../components/ui';

export function ProgressScreen({ jobId, onReview, onRestart }: { jobId: string | null; onReview: () => void; onRestart: () => void }) {
  if (!jobId) {
    return (
      <section aria-labelledby="screen-title">
        <ScreenHead title="진행 상황" />
        <EmptyState title="진행 중인 번역이 없어요" action={<button className="btn btn-primary" onClick={onRestart}>옵션으로 가서 시작하기</button>}>
          번역을 시작하면 이곳에서 진행 상황을 실시간으로 볼 수 있어요.
        </EmptyState>
      </section>
    );
  }
  return <ProgressView jobId={jobId} onReview={onReview} onRestart={onRestart} />;
}

function phasesFor(state: JobState): JobPhase[] {
  const list: JobPhase[] = ['analyze'];
  if (state.options.twoPhase) list.push('names');
  list.push('texts');
  if (state.options.reviewPass) list.push('review');
  list.push('done');
  return list;
}

function ProgressView({ jobId, onReview, onRestart }: { jobId: string; onReview: () => void; onRestart: () => void }) {
  const { state, logs, connection, error, setState } = useJobStream(jobId);
  const providers = useProviders();
  const [confirming, setConfirming] = useState(false);
  const cancel = useMutation({
    mutationFn: () => api.cancelJob(jobId),
    onSuccess: (s) => {
      setState(s);
      setConfirming(false);
    },
  });

  const logRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  if (error && !state) {
    return (
      <section aria-labelledby="screen-title">
        <ScreenHead title="진행 상황" />
        <Notice tone="bad" title="작업을 찾지 못했어요" action={<button className="btn" onClick={onRestart}>새로 시작하기</button>}>
          {error}
        </Notice>
      </section>
    );
  }
  if (!state) {
    return (
      <section aria-labelledby="screen-title">
        <ScreenHead title="진행 상황" />
        <Spinner label="진행 상황을 불러오는 중이에요" />
      </section>
    );
  }

  const total = overallProgress(state);
  const finished = isFinished(state.status);
  const phases = phasesFor(state);
  const currentIdx = Math.max(0, phases.indexOf(state.phase));
  const title =
    state.status === 'completed' ? '번역이 끝났어요' : state.status === 'cancelled' ? '번역을 멈췄어요' : state.status === 'failed' ? '번역에 실패했어요' : '번역하는 중이에요';

  return (
    <section aria-labelledby="screen-title">
      <ScreenHead title={title} lead={`${providers.data?.find((p) => p.id === state.provider.id)?.label ?? state.provider.id}${state.provider.model ? ` · ${state.provider.model}` : ''} 로 번역하고 있어요.`} />

      {connection === 'reconnecting' && !finished && <Notice tone="warn" title="서버와 연결이 잠깐 끊겼어요">자동으로 다시 연결하는 중이에요. 번역은 서버에서 계속돼요.</Notice>}
      {state.error && <Notice tone="bad" title="오류">{state.error}</Notice>}

      <div className="panel">
        <div className="overall">
          <div>
            <p className="big-number" aria-live="off">
              {nf.format(total.done)} <span className="muted">/ {nf.format(total.total)}</span>
            </p>
            <p className="muted">전체 문장{total.failed > 0 ? ` · 실패 ${nf.format(total.failed)}개` : ''}</p>
          </div>
          <div className="overall-bar">
            <ProgressBar value={total.done} max={total.total} label="전체 진행률" />
            <span className="muted">{total.total ? Math.round((total.done / total.total) * 100) : 0}%</span>
          </div>
        </div>

        <ol className="phases" aria-label="번역 단계">
          {phases.map((ph, i) => (
            <li key={ph} className={i < currentIdx || state.phase === 'done' ? 'is-done' : i === currentIdx ? 'is-current' : ''} aria-current={i === currentIdx && !finished ? 'step' : undefined}>
              {PHASE_LABEL[ph]}
            </li>
          ))}
        </ol>
      </div>

      <h3 className="section-title">모드별 진행</h3>
      <ul className="job-mods">
        {state.mods.filter((m) => m.total > 0).map((m) => (
          <li key={m.uploadId}>
            <div className="job-mod-head">
              <strong>{m.name}</strong>
              <span className="muted">
                {nf.format(m.done)} / {nf.format(m.total)}
                {m.failed > 0 && <> · <span className="bad-text">실패 {m.failed}</span></>}
              </span>
              <Badge tone={m.status === 'done' ? 'good' : m.status === 'failed' ? 'bad' : m.status === 'running' ? 'info' : 'neutral'}>
                {{ pending: '대기', running: '진행 중', done: '완료', failed: '실패', cancelled: '취소됨' }[m.status]}
              </Badge>
            </div>
            <ProgressBar value={m.done} max={m.total} label={`${m.name} 진행률`} tone={m.failed > 0 && m.status === 'failed' ? 'bad' : undefined} />
          </li>
        ))}
      </ul>

      {finished && (
        <p className="count-line">
          {(['translated', 'memory', 'existing', 'skipped', 'flagged', 'failed'] as const)
            .filter((s) => state.counts[s] > 0)
            .map((s) => `${STATUS_LABEL[s]} ${nf.format(state.counts[s])}`)
            .join(' · ')}
        </p>
      )}

      <h3 className="section-title">기록</h3>
      {logs.length === 0 ? (
        <p className="muted">아직 기록이 없어요.</p>
      ) : (
        <ol className="log" ref={logRef} role="log" aria-label="번역 기록" tabIndex={0}>
          {logs.map((l, i) => (
            <li key={i} className={`log-${l.level}`}>
              <time dateTime={l.at}>{new Date(l.at).toLocaleTimeString('ko-KR', { hour12: false })}</time> {l.message}
            </li>
          ))}
        </ol>
      )}

      {cancel.isError && <Notice tone="bad" title="취소하지 못했어요">{errorMessage(cancel.error)}</Notice>}

      <footer className="screen-foot">
        {!finished ? (
          confirming ? (
            <div className="row" role="group" aria-label="취소 확인">
              <span>정말 멈출까요? 지금까지 번역한 내용은 방주에 남아요.</span>
              <button className="btn btn-danger" onClick={() => cancel.mutate()} disabled={cancel.isPending}>{cancel.isPending ? '멈추는 중…' : '네, 멈출게요'}</button>
              <button className="btn btn-quiet" onClick={() => setConfirming(false)}>계속 번역</button>
            </div>
          ) : (
            <button className="btn" onClick={() => setConfirming(true)}>번역 취소</button>
          )
        ) : (
          <button className="btn btn-quiet" onClick={onRestart}>새로 번역하기</button>
        )}
        <button className="btn btn-primary" disabled={!finished} onClick={onReview}>
          다음: 결과 검토하기
        </button>
      </footer>
    </section>
  );
}
