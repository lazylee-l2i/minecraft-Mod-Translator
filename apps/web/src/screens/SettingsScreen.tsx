import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { GlossaryTerm } from '@mct/shared';
import { api, errorMessage, saveBlob } from '../api/client';
import { nf } from '../lib/format';
import { EmptyState, Notice, ScreenHead, Spinner } from '../components/ui';

type Tab = 'style' | 'glossary' | 'memory';
const TABS: { id: Tab; label: string }[] = [
  { id: 'style', label: '번역 스타일' },
  { id: 'glossary', label: '용어집' },
  { id: 'memory', label: '방주(번역 기록)' },
];

export function SettingsScreen() {
  const [tab, setTab] = useState<Tab>('style');
  const onKey = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const n = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
      if (n) {
        setTab(n.id);
        document.getElementById(`tab-${n.id}`)?.focus();
      }
    }
  };
  return (
    <section aria-labelledby="screen-title">
      <ScreenHead title="설정" lead="번역 스타일, 용어, 번역 기록을 관리해요. 바꾼 내용은 다음 번역부터 적용돼요." />
      <div role="tablist" aria-label="설정 항목" className="tabs" onKeyDown={onKey}>
        {TABS.map((t) => (
          <button key={t.id} id={`tab-${t.id}`} role="tab" aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1} className={`tab${tab === t.id ? ' is-on' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'style' && <StyleGuide />}
        {tab === 'glossary' && <Glossary />}
        {tab === 'memory' && <Memory />}
      </div>
    </section>
  );
}

function StyleGuide() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const [text, setText] = useState<string | null>(null);
  const id = useId();
  const value = text ?? settings.data?.styleGuide ?? '';
  const dirty = settings.data ? value !== settings.data.styleGuide : false;
  const save = useMutation({
    mutationFn: (styleGuide: string) => api.saveSettings({ styleGuide }),
    onSuccess: () => { setText(null); return qc.invalidateQueries({ queryKey: ['settings'] }); },
  });
  if (settings.isPending) return <Spinner label="불러오는 중이에요" />;
  if (settings.isError) return <Notice tone="bad" title="설정을 불러오지 못했어요" action={<button className="btn" onClick={() => settings.refetch()}>다시 시도</button>}>{errorMessage(settings.error)}</Notice>;
  return (
    <div className="panel">
      <div className="field">
        <label htmlFor={id}>번역 스타일 가이드</label>
        <textarea id={id} rows={10} value={value} onChange={(e) => setText(e.target.value)} />
        <p className="hint">AI에게 전하는 말투와 표기 규칙이에요. 결과 형식과 서식 기호 보호 같은 기본 규칙은 여기서 바꿀 수 없고 항상 적용돼요.</p>
      </div>
      {save.isError && <Notice tone="bad" title="저장하지 못했어요">{errorMessage(save.error)}</Notice>}
      {save.isSuccess && !dirty && <Notice tone="good" title="저장했어요" />}
      <div className="row">
        <button className="btn btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate(value)}>{save.isPending ? '저장하는 중…' : '저장'}</button>
        <button className="btn" disabled={save.isPending || value === settings.data.defaultStyleGuide} onClick={() => setText(settings.data.defaultStyleGuide)}>기본값으로 되돌리기</button>
        {dirty && <span className="hint">저장하지 않은 변경이 있어요.</span>}
      </div>
    </div>
  );
}

interface Row extends GlossaryTerm { _k: number }

function Glossary() {
  const qc = useQueryClient();
  const terms = useQuery({ queryKey: ['glossary'], queryFn: api.glossary });
  const builtin = useQuery({ queryKey: ['glossary', 'builtin'], queryFn: api.builtinGlossary });
  const [rows, setRows] = useState<Row[] | null>(null);
  const [filter, setFilter] = useState('');
  const seq = useRef(1);
  useEffect(() => {
    if (terms.data && rows === null) setRows(terms.data.map((t) => ({ ...t, _k: seq.current++ })));
  }, [terms.data, rows]);
  const save = useMutation({
    mutationFn: (r: Row[]) => api.saveGlossary(r.filter((x) => x.source.trim() && x.target.trim()).map(({ _k, ...t }) => t)),
    onSuccess: (saved) => { setRows(saved.map((t) => ({ ...t, _k: seq.current++ }))); void qc.invalidateQueries({ queryKey: ['glossary'] }); },
  });
  if (terms.isPending || rows === null) return terms.isError ? <Notice tone="bad" title="용어집을 불러오지 못했어요">{errorMessage(terms.error)}</Notice> : <Spinner label="불러오는 중이에요" />;
  const update = (k: number, patch: Partial<GlossaryTerm>) => setRows(rows.map((r) => (r._k === k ? { ...r, ...patch } : r)));
  const shown = (builtin.data ?? []).filter((t) => !filter || t.source.toLowerCase().includes(filter.toLowerCase()) || t.target.includes(filter));
  return (
    <div className="stack">
      <div className="panel">
        <h3>내 용어집</h3>
        <p className="hint">여기에 적은 번역은 항상 우선해서 쓰여요. 예: Creeper → 크리퍼</p>
        {rows.length === 0 ? (
          <EmptyState title="아직 등록한 용어가 없어요">모드에서 이름이 매번 다르게 번역된다면 여기에 정해 두세요.</EmptyState>
        ) : (
          <table className="glossary-table">
            <thead><tr><th scope="col">원문</th><th scope="col">번역</th><th scope="col">메모</th><th scope="col">대소문자 구분</th><th scope="col"><span className="sr-only">삭제</span></th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r._k}>
                  <td data-label="원문"><input aria-label={`${i + 1}번 용어 원문`} value={r.source} onChange={(e) => update(r._k, { source: e.target.value })} /></td>
                  <td data-label="번역"><input aria-label={`${i + 1}번 용어 번역`} value={r.target} onChange={(e) => update(r._k, { target: e.target.value })} /></td>
                  <td data-label="메모"><input aria-label={`${i + 1}번 용어 메모`} value={r.note ?? ''} onChange={(e) => update(r._k, { note: e.target.value })} /></td>
                  <td data-label="대소문자 구분"><input type="checkbox" aria-label={`${i + 1}번 용어 대소문자 구분`} checked={r.caseSensitive} onChange={(e) => update(r._k, { caseSensitive: e.target.checked })} /></td>
                  <td><button className="btn btn-quiet" onClick={() => setRows(rows.filter((x) => x._k !== r._k))} aria-label={`${r.source || `${i + 1}번`} 용어 삭제`}>삭제</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {save.isError && <Notice tone="bad" title="저장하지 못했어요">{errorMessage(save.error)}</Notice>}
        {save.isSuccess && <Notice tone="good" title="용어집을 저장했어요" />}
        <div className="row">
          <button className="btn" onClick={() => setRows([...rows, { id: '', source: '', target: '', caseSensitive: false, _k: seq.current++ }])}>용어 추가</button>
          <button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate(rows)}>{save.isPending ? '저장하는 중…' : '용어집 저장'}</button>
        </div>
      </div>

      <details className="panel">
        <summary>기본 제공 용어 보기 ({builtin.data ? nf.format(builtin.data.length) : '…'}개, 읽기 전용)</summary>
        <label className="inline-field"><span>찾기</span><input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
        <ul className="builtin">
          {shown.map((t) => <li key={t.id}><span>{t.source}</span><span aria-hidden="true">→</span><strong>{t.target}</strong></li>)}
        </ul>
      </details>
    </div>
  );
}

function Memory() {
  const qc = useQueryClient();
  const stats = useQuery({ queryKey: ['memory'], queryFn: api.memoryStats });
  const exportMut = useMutation({ mutationFn: api.exportMemory, onSuccess: saveBlob });
  const importMut = useMutation({ mutationFn: (f: File) => api.importMemory(f), onSuccess: () => qc.invalidateQueries({ queryKey: ['memory'] }) });
  if (stats.isPending) return <Spinner label="불러오는 중이에요" />;
  if (stats.isError) return <Notice tone="bad" title="방주 정보를 불러오지 못했어요" action={<button className="btn" onClick={() => stats.refetch()}>다시 시도</button>}>{errorMessage(stats.error)}</Notice>;
  const s = stats.data;
  return (
    <div className="panel">
      <p className="hint">방주는 번역한 문장을 이 컴퓨터에 쌓아 두는 기록이에요. 같은 문장은 다음에 AI 없이 바로 가져와요.</p>
      <dl className="facts">
        <div><dt>저장된 문장</dt><dd>{nf.format(s.total)}개</dd></div>
        <div><dt>AI 번역</dt><dd>{nf.format(s.byOrigin.ai)}개</dd></div>
        <div><dt>직접 수정</dt><dd>{nf.format(s.byOrigin.human)}개</dd></div>
        <div><dt>모드에 있던 번역</dt><dd>{nf.format(s.byOrigin.existing)}개</dd></div>
        <div><dt>모드 수</dt><dd>{nf.format(s.mods)}개</dd></div>
        <div><dt>저장 위치</dt><dd className="path">{s.dbPath}</dd></div>
      </dl>
      {exportMut.isError && <Notice tone="bad" title="내보내지 못했어요">{errorMessage(exportMut.error)}</Notice>}
      {importMut.isError && <Notice tone="bad" title="가져오지 못했어요">{errorMessage(importMut.error)}</Notice>}
      {importMut.isSuccess && <Notice tone="good" title={`${nf.format(importMut.data.imported)}개를 가져왔어요`}>{importMut.data.skipped > 0 ? `${nf.format(importMut.data.skipped)}개는 더 좋은 번역이 이미 있어 건너뛰었어요.` : undefined}</Notice>}
      <div className="row">
        <button className="btn" disabled={exportMut.isPending} onClick={() => exportMut.mutate()}>{exportMut.isPending ? '내보내는 중…' : '방주 내보내기 (.json)'}</button>
        <input id="ark-file" className="sr-only" type="file" accept=".json,application/json" onChange={(e) => { const f = e.target.files?.[0]; if (f) importMut.mutate(f); e.target.value = ''; }} />
        <label htmlFor="ark-file" className="btn file-label">{importMut.isPending ? '가져오는 중…' : '방주 가져오기'}</label>
      </div>
    </div>
  );
}
