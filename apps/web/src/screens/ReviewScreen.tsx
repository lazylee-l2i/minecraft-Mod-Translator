import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Entry, EntryStatus, RetranslateRequest } from '@mct/shared';
import { api, errorMessage } from '../api/client';
import { useDebounced } from '../api/hooks';
import { entryKey, nf, STATUS_LABEL, STATUS_TONE } from '../lib/format';
import { checkPlaceholders, placeholderWarning } from '../lib/placeholders';
import { Badge, EmptyState, Notice, ScreenHead, Spinner } from '../components/ui';
import { HighlightedText } from '../components/HighlightedText';

const PAGE_SIZE = 100;

type Filter = 'problems' | 'all' | EntryStatus;

const FILTER_STATUS: Record<Filter, string | undefined> = {
  problems: 'failed,flagged',
  all: undefined,
  failed: 'failed',
  flagged: 'flagged',
  translated: 'translated',
  memory: 'memory',
  existing: 'existing',
  human: 'human',
  skipped: 'skipped',
  pending: 'pending',
};

const FILTER_ORDER: Filter[] = ['problems', 'failed', 'flagged', 'all', 'translated', 'memory', 'human', 'existing', 'skipped'];

function filterCount(filter: Filter, counts: Record<EntryStatus, number> | undefined): number | undefined {
  if (!counts) return undefined;
  if (filter === 'problems') return counts.failed + counts.flagged;
  if (filter === 'all') return Object.values(counts).reduce((a, b) => a + b, 0);
  return counts[filter];
}

const filterLabel = (f: Filter) => (f === 'problems' ? '문제 있는 것만' : f === 'all' ? '전체' : STATUS_LABEL[f]);

export function ReviewScreen({ jobId, onProgress, onExport, onRestart }: { jobId: string | null; onProgress: () => void; onExport: () => void; onRestart: () => void }) {
  if (!jobId) {
    return (
      <section aria-labelledby="screen-title">
        <ScreenHead title="결과 검토" />
        <EmptyState title="검토할 번역이 아직 없어요" action={<button className="btn btn-primary" onClick={onRestart}>번역 시작하러 가기</button>}>
          번역이 끝나면 원문과 번역을 나란히 보고 고칠 수 있어요.
        </EmptyState>
      </section>
    );
  }
  return <ReviewView jobId={jobId} onProgress={onProgress} onExport={onExport} />;
}

interface Target {
  uploadId: string;
  file: string;
  key: string;
}

function ReviewView({ jobId, onProgress, onExport }: { jobId: string; onProgress: () => void; onExport: () => void }) {
  const qc = useQueryClient();
  const job = useQuery({ queryKey: ['job', jobId], queryFn: () => api.job(jobId), refetchInterval: (q) => (q.state.data?.status === 'running' ? 2000 : false) });
  const counts = job.data?.counts;

  const [filter, setFilter] = useState<Filter | null>(null);
  const [uploadId, setUploadId] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, setSelected] = useState<Map<string, Target>>(new Map());
  const [flash, setFlash] = useState('');
  const [confirmAll, setConfirmAll] = useState(false);
  const q = useDebounced(search.trim(), 300);

  // Problems first: open on failed/flagged when there are any, otherwise show everything.
  const effectiveFilter: Filter = filter ?? (counts ? (counts.failed + counts.flagged > 0 ? 'problems' : 'all') : 'all');
  const filterReady = filter !== null || !!counts;

  const entries = useQuery({
    queryKey: ['entries', jobId, effectiveFilter, uploadId, q, page],
    queryFn: () => api.entries(jobId, { uploadId: uploadId || undefined, status: FILTER_STATUS[effectiveFilter], q: q || undefined, offset: page * PAGE_SIZE, limit: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    enabled: filterReady,
  });

  const save = useMutation({
    mutationFn: (v: { entry: Entry; target: string }) => api.editEntry(jobId, { uploadId: v.entry.uploadId, file: v.entry.file, key: v.entry.key, target: v.target }),
    onSuccess: (_r, v) => {
      setEditing(null);
      setFlash(`저장했어요: ${v.entry.key}. 방주에 ‘직접 수정’으로 기록돼요.`);
      void qc.invalidateQueries({ queryKey: ['entries', jobId] });
      void qc.invalidateQueries({ queryKey: ['job', jobId] });
    },
  });

  const retranslate = useMutation({
    mutationFn: (req: RetranslateRequest) => api.retranslate(jobId, req),
    onSuccess: () => {
      setSelected(new Map());
      void qc.invalidateQueries({ queryKey: ['job', jobId] });
      void qc.invalidateQueries({ queryKey: ['entries', jobId] });
      onProgress();
    },
  });

  const items = entries.data?.items ?? [];
  const total = entries.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const from = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const to = Math.min(total, (page + 1) * PAGE_SIZE);
  const running = job.data?.status === 'running' || job.data?.status === 'queued';

  const resetPaging = () => {
    setPage(0);
    setEditing(null);
  };

  const toggle = (e: Entry) =>
    setSelected((prev) => {
      const next = new Map(prev);
      const k = entryKey(e);
      if (next.has(k)) next.delete(k);
      else next.set(k, { uploadId: e.uploadId, file: e.file, key: e.key });
      return next;
    });
  const allOnPage = items.length > 0 && items.every((e) => selected.has(entryKey(e)));
  const togglePage = () =>
    setSelected((prev) => {
      const next = new Map(prev);
      for (const e of items) {
        if (allOnPage) next.delete(entryKey(e));
        else next.set(entryKey(e), { uploadId: e.uploadId, file: e.file, key: e.key });
      }
      return next;
    });

  return (
    <section aria-labelledby="screen-title">
      <ScreenHead title="번역 결과를 검토하세요" lead="실패하거나 확인이 필요한 문장이 먼저 보여요. 문장을 눌러 직접 고칠 수 있어요." />

      {running && <Notice tone="info" title="번역이 아직 진행 중이에요" action={<button className="btn" onClick={onProgress}>진행 화면 보기</button>}>끝나면 이 목록이 자동으로 갱신돼요.</Notice>}
      {job.isError && <Notice tone="bad" title="작업 정보를 불러오지 못했어요">{errorMessage(job.error)}</Notice>}

      <div className="toolbar">
        <div className="chips" role="group" aria-label="상태로 걸러 보기">
          {FILTER_ORDER.map((f) => {
            const c = filterCount(f, counts);
            if (c === 0 && f !== 'problems' && f !== 'all') return null;
            return (
              <button key={f} className={`chip${effectiveFilter === f ? ' is-on' : ''}${f === 'problems' || f === 'failed' ? ' chip-strong' : ''}`} aria-pressed={effectiveFilter === f} onClick={() => { setFilter(f); resetPaging(); }}>
                {filterLabel(f)}
                {c !== undefined && <span className="chip-count">{nf.format(c)}</span>}
              </button>
            );
          })}
        </div>
        <div className="filters">
          <label className="inline-field">
            <span>모드</span>
            <select value={uploadId} onChange={(e) => { setUploadId(e.target.value); resetPaging(); }}>
              <option value="">전체 모드</option>
              {job.data?.mods.filter((m) => m.total > 0).map((m) => (
                <option key={m.uploadId} value={m.uploadId}>{m.name}</option>
              ))}
            </select>
          </label>
          <label className="inline-field grow">
            <span>검색</span>
            <input type="search" value={search} placeholder="키, 원문, 번역에서 찾기" onChange={(e) => { setSearch(e.target.value); resetPaging(); }} />
          </label>
        </div>
      </div>

      <div className="bulkbar" aria-live="polite">
        <span>{selected.size > 0 ? `${nf.format(selected.size)}개 선택됨` : flash || '왼쪽 체크박스로 고른 문장을 다시 번역할 수 있어요.'}</span>
        <div className="row">
          {selected.size > 0 && <button className="btn btn-quiet" onClick={() => setSelected(new Map())}>선택 해제</button>}
          <button className="btn" disabled={selected.size === 0 || retranslate.isPending} onClick={() => retranslate.mutate({ items: [...selected.values()] })}>
            {retranslate.isPending ? '요청하는 중…' : `선택한 문장 다시 번역${selected.size ? ` (${selected.size})` : ''}`}
          </button>
          <button className="btn" disabled={total === 0 || retranslate.isPending} onClick={() => setConfirmAll(true)}>
            현재 필터 전체 다시 번역{total > 0 ? ` (${nf.format(total)})` : ''}
          </button>
        </div>
      </div>
      {confirmAll && (
        <Notice
          tone="warn"
          title={`${nf.format(total)}개 문장을 다시 번역할까요?`}
          action={
            <div className="row" role="group" aria-label="전체 다시 번역 확인">
              <button
                className="btn btn-primary"
                disabled={retranslate.isPending}
                onClick={() => {
                  setConfirmAll(false);
                  const status = FILTER_STATUS[effectiveFilter]?.split(',') as EntryStatus[] | undefined;
                  retranslate.mutate({ filter: { uploadId: uploadId || undefined, status, q: q || undefined } });
                }}
              >
                네, 다시 번역
              </button>
              <button className="btn btn-quiet" onClick={() => setConfirmAll(false)}>취소</button>
            </div>
          }
        >
          지금 필터({filterLabel(effectiveFilter)}{uploadId ? ', 선택한 모드' : ''}{q ? `, 검색 “${q}”` : ''})에 맞는 모든 문장을 AI로 다시 번역해요. 직접 고친 내용도 덮어쓸 수 있어요.
        </Notice>
      )}
      {retranslate.isError && <Notice tone="bad" title="다시 번역하지 못했어요">{errorMessage(retranslate.error)}</Notice>}

      {entries.isError && (
        <Notice tone="bad" title="목록을 불러오지 못했어요" action={<button className="btn" onClick={() => entries.refetch()}>다시 시도</button>}>{errorMessage(entries.error)}</Notice>
      )}
      {(entries.isPending && filterReady) && <Spinner label="번역 결과를 불러오는 중이에요" />}
      {entries.isSuccess && items.length === 0 && (
        <EmptyState
          action={q && effectiveFilter !== 'all' ? <button className="btn" onClick={() => { setFilter('all'); resetPaging(); }}>이 필터에는 없어요 — 전체에서 찾기</button> : undefined}
          title={q || uploadId ? '조건에 맞는 문장이 없어요' : effectiveFilter === 'problems' ? '문제 있는 문장이 없어요' : '이 상태의 문장이 없어요'}
        >
          {effectiveFilter === 'problems' && !q ? '실패하거나 확인이 필요한 문장이 없어요. 다른 상태를 눌러 전체 결과를 볼 수도 있어요.' : '검색어나 필터를 바꿔 보세요.'}
        </EmptyState>
      )}

      {items.length > 0 && (
        <div className={`table-wrap${entries.isPlaceholderData ? ' is-stale' : ''}`}>
          <table className="entries">
            <caption className="sr-only">원문과 번역 비교표</caption>
            <thead>
              <tr>
                <th scope="col" className="col-check">
                  <input type="checkbox" aria-label="이 페이지 전체 선택" checked={allOnPage} onChange={togglePage} />
                </th>
                <th scope="col">원문</th>
                <th scope="col">번역</th>
                <th scope="col" className="col-status">상태</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <EntryRow
                  key={entryKey(e)}
                  entry={e}
                  selected={selected.has(entryKey(e))}
                  onToggle={() => toggle(e)}
                  editing={editing === entryKey(e)}
                  onEdit={() => { setEditing(entryKey(e)); setFlash(''); save.reset(); }}
                  onCancel={() => setEditing(null)}
                  onSave={(target) => save.mutate({ entry: e, target })}
                  saving={save.isPending}
                  saveError={editing === entryKey(e) && save.isError ? errorMessage(save.error) : null}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > 0 && (
        <nav className="pager" aria-label="페이지 이동">
          <span aria-live="polite">{nf.format(from)}–{nf.format(to)} / 총 {nf.format(total)}개</span>
          <div className="row">
            <button className="btn" disabled={page === 0} onClick={() => { setPage(page - 1); setEditing(null); }}>이전 {PAGE_SIZE}개</button>
            <span className="muted">{page + 1} / {pages}</span>
            <button className="btn" disabled={page + 1 >= pages} onClick={() => { setPage(page + 1); setEditing(null); }}>다음 {PAGE_SIZE}개</button>
          </div>
        </nav>
      )}

      <footer className="screen-foot">
        <button className="btn btn-quiet" onClick={onProgress}>진행 화면</button>
        <button className="btn btn-primary" onClick={onExport}>다음: 리소스팩 내보내기</button>
      </footer>
    </section>
  );
}

function EntryRow({ entry, selected, onToggle, editing, onEdit, onCancel, onSave, saving, saveError }: {
  entry: Entry;
  selected: boolean;
  onToggle: () => void;
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onSave: (target: string) => void;
  saving: boolean;
  saveError: string | null;
}) {
  const editBtn = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing) editBtn.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  return (
    <tr className={`row-${entry.status}${selected ? ' is-selected' : ''}`}>
      <td className="col-check" data-label="">
        <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`${entry.key} 선택`} />
      </td>
      <td className="col-source" data-label="원문">
        <code className="key">{entry.key}</code>
        {!/\/lang\/[^/]+$/.test(entry.file) && <span className="entry-file">{entry.file}</span>}
        <div className="text"><HighlightedText text={entry.source} /></div>
      </td>
      <td className="col-target" data-label="번역">
        {editing ? (
          <Editor entry={entry} onCancel={onCancel} onSave={onSave} saving={saving} error={saveError} />
        ) : (
          <>
            <button ref={editBtn} className="target-btn" onClick={onEdit} aria-label={`${entry.key} 번역 수정`}>
              {entry.target ? <span className="text"><HighlightedText text={entry.target} /></span> : <span className="muted">번역이 없어요. 눌러서 직접 입력하세요.</span>}
              <span className="edit-hint" aria-hidden="true">수정</span>
            </button>
            {entry.issues.length > 0 && (
              <ul className="issues">
                {entry.issues.map((i, n) => <li key={n}>{i}</li>)}
              </ul>
            )}
          </>
        )}
      </td>
      <td className="col-status" data-label="상태">
        <Badge tone={STATUS_TONE[entry.status]}>{STATUS_LABEL[entry.status]}</Badge>
      </td>
    </tr>
  );
}

function Editor({ entry, onCancel, onSave, saving, error }: { entry: Entry; onCancel: () => void; onSave: (v: string) => void; saving: boolean; error: string | null }) {
  const [value, setValue] = useState(entry.target ?? '');
  const ref = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const warnId = useId();
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const check = checkPlaceholders(entry.source, value);
  const warning = placeholderWarning(check);
  const empty = value.trim() === '';

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      // Enter while composing Hangul only commits the syllable; it must not save.
      e.preventDefault();
      if (!empty && !saving) onSave(value);
    }
  };

  return (
    <div className="editor">
      <textarea
        ref={ref}
        value={value}
        rows={Math.min(6, Math.max(2, Math.ceil(value.length / 40)))}
        aria-label={`${entry.key} 번역 수정`}
        aria-describedby={`${hintId} ${warning ? warnId : ''}`}
        aria-invalid={warning ? true : undefined}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {warning && <p className="warn-text" id={warnId} role="alert">{warning}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="editor-actions">
        <span className="hint" id={hintId}>Enter 저장 · Esc 취소 · Shift+Enter 줄바꿈</span>
        <button className="btn btn-quiet" onClick={onCancel}>취소</button>
        <button className="btn btn-primary" disabled={empty || saving} onClick={() => onSave(value)}>
          {saving ? '저장하는 중…' : warning ? '그래도 저장' : '저장'}
        </button>
      </div>
    </div>
  );
}
