import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ModSummary } from '@mct/shared';
import { api, errorMessage } from '../api/client';
import { useMods } from '../api/queries';
import { LOADER_LABEL, nf, percent } from '../lib/format';
import { fromDrop, fromInput, toUploads, type Picked } from '../lib/pickFiles';
import { Badge, EmptyState, Notice, ProgressBar, ScreenHead, Spinner } from '../components/ui';

export function ModsScreen({ onNext, onBack }: { onNext: () => void; onBack: () => void }) {
  const qc = useQueryClient();
  const mods = useMods();
  const folderRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [rejected, setRejected] = useState<{ fileName: string; reason: string }[]>([]);

  const upload = useMutation({
    mutationFn: async (picked: Promise<Picked[]>) => {
      setProgress(null);
      setRejected([]);
      const files = await toUploads(await picked);
      if (!files.length) throw new Error('이 폴더에서 모드(.jar)나 번역할 파일을 찾지 못했어요. mods 폴더가 들어 있는 모드팩 폴더인지 확인해 주세요.');
      setProgress({ done: 0, total: files.length });
      return api.uploadMods(files, (done) => setProgress({ done, total: files.length }));
    },
    onSuccess: (r) => setRejected(r.rejected),
    onSettled: () => qc.invalidateQueries({ queryKey: ['mods'] }), // earlier requests may have succeeded before a failure
  });
  const clear = useMutation({
    mutationFn: api.clearMods,
    onSuccess: () => {
      setConfirmClear(false);
      setRejected([]);
      return qc.invalidateQueries({ queryKey: ['mods'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeMod(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['mods'] }),
  });

  // React has no typed prop for folder selection
  useEffect(() => folderRef.current?.setAttribute('webkitdirectory', ''), []);

  const pick = (input: HTMLInputElement) => {
    const list = fromInput(input.files);
    input.value = '';
    if (list.length) upload.mutate(Promise.resolve(list));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!upload.isPending) upload.mutate(fromDrop(e.dataTransfer));
  };

  const items = mods.data ?? [];
  const total = items.reduce((n, m) => n + m.totalEntries, 0);
  const missing = items.reduce((n, m) => n + missingEntries(m), 0);
  const packs = items.filter((m) => m.pack);
  const singles = items.filter((m) => !m.pack);
  // a modpack brings hundreds of mods: keep the ones that need work in view
  const active = singles.filter((m) => missingEntries(m) > 0);
  const idle = singles.filter((m) => missingEntries(m) === 0);
  const listOnly = packs.find((m) => m.pack!.listedMods > 0 && singles.length < m.pack!.listedMods / 2);
  const row = (m: ModSummary) => <ModRow key={m.uploadId} mod={m} busy={remove.isPending && remove.variables === m.uploadId} onRemove={() => remove.mutate(m.uploadId)} />;

  return (
    <section aria-labelledby="screen-title">
      <ScreenHead title="번역할 모드나 모드팩을 올리세요" lead="모드 파일(.jar) 여러 개, 모드팩 파일(.zip, .mrpack), 모드팩 폴더를 모두 받을 수 있어요. 파일은 이 컴퓨터 안에서만 처리돼요." />

      <div
        className={`dropzone${dragging ? ' is-dragging' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <p>
          <strong>파일이나 모드팩 폴더를 여기에 끌어다 놓으세요</strong>
        </p>
        <p className="muted">또는</p>
        <div className="row pick-row">
          <span>
            <input id="mod-files" className="sr-only" type="file" accept=".jar,.zip,.mrpack" multiple disabled={upload.isPending} onChange={(e) => pick(e.target)} />
            <label htmlFor="mod-files" className="btn btn-primary file-label">
              파일 고르기
            </label>
          </span>
          <span>
            <input ref={folderRef} id="mod-folder" className="sr-only" type="file" multiple disabled={upload.isPending} onChange={(e) => pick(e.target)} />
            <label htmlFor="mod-folder" className="btn file-label">
              폴더 고르기
            </label>
          </span>
        </div>
        <p className="hint">모드팩은 설치된 폴더(mods, config, kubejs가 보이는 곳)를 통째로 올리는 것이 가장 정확해요.</p>
      </div>

      {upload.isPending && <Spinner label={progress && progress.total > 1 ? `파일을 분석하는 중이에요 (${nf.format(progress.done)} / ${nf.format(progress.total)})` : '파일을 분석하는 중이에요. 큰 파일은 조금 걸릴 수 있어요.'} />}
      {upload.isError && (
        <Notice tone="bad" title="올리지 못했어요">
          {errorMessage(upload.error)}
        </Notice>
      )}
      {rejected.length > 0 && (
        <Notice tone="warn" title={`${rejected.length}개 파일은 건너뛰었어요`}>
          {rejected.slice(0, 5).map((r) => `${r.fileName}: ${r.reason}`).join(' / ')}
          {rejected.length > 5 && ` 외 ${rejected.length - 5}개`}
        </Notice>
      )}
      {remove.isError && <Notice tone="bad" title="제거하지 못했어요">{errorMessage(remove.error)}</Notice>}

      {mods.isPending && <Spinner label="올린 모드를 불러오는 중이에요" />}
      {mods.isError && (
        <Notice tone="bad" title="모드 목록을 불러오지 못했어요" action={<button className="btn" onClick={() => mods.refetch()}>다시 시도</button>}>
          {errorMessage(mods.error)}
        </Notice>
      )}
      {mods.isSuccess && items.length === 0 && (
        <EmptyState title="아직 올린 모드가 없어요">파일을 올리면 번역할 문장 수와 기존 한국어 번역 비율을 알려 드려요.</EmptyState>
      )}
      {items.length > 0 && (
        <>
          <div className="list-head">
            <p className="summary-line" aria-live="polite">
              {packs.length > 0 && `모드팩 ${nf.format(packs.length)}개 · `}모드 {nf.format(singles.length)}개 · 문장 {nf.format(total)}개 중 한국어가 없는 문장 {nf.format(missing)}개
            </p>
            {items.length > 1 &&
              (confirmClear ? (
                <div className="row" role="group" aria-label="모두 제거 확인">
                  <span>목록을 비울까요?</span>
                  <button className="btn btn-danger" disabled={clear.isPending} onClick={() => clear.mutate()}>{clear.isPending ? '제거 중…' : '네, 비울게요'}</button>
                  <button className="btn btn-quiet" onClick={() => setConfirmClear(false)}>취소</button>
                </div>
              ) : (
                <button className="btn btn-quiet" onClick={() => setConfirmClear(true)}>모두 제거</button>
              ))}
          </div>
          {clear.isError && <Notice tone="bad" title="제거하지 못했어요">{errorMessage(clear.error)}</Notice>}
          {listOnly && !upload.isPending && (
            <Notice tone="warn" title={`${listOnly.name}: 모드 ${nf.format(listOnly.pack!.listedMods)}개는 이름만 적혀 있어요`}>
              모드팩 파일에는 모드가 들어 있지 않고 목록만 있는 경우가 많아요. 아이템 이름까지 번역하려면 런처로 모드팩을 설치한 뒤 설치된 폴더나 그 안의 mods 폴더를 올려 주세요. 지금 상태로는 모드팩이 직접 추가한 문장(퀘스트, 안내서 등)만 번역해요.
            </Notice>
          )}
          <ul className="mod-list">{[...packs, ...active].map(row)}</ul>
          {idle.length > 0 && (
            <details className="idle-mods">
              <summary>번역할 문장이 없거나 이미 모두 한국어인 모드 {nf.format(idle.length)}개</summary>
              <ul className="mod-list">{idle.map(row)}</ul>
            </details>
          )}
        </>
      )}

      <footer className="screen-foot">
        <button className="btn btn-quiet" onClick={onBack}>이전</button>
        <button className="btn btn-primary" disabled={items.length === 0} onClick={onNext}>
          다음: 옵션 정하기
        </button>
      </footer>
    </section>
  );
}

const missingEntries = (m: ModSummary) => m.totalEntries - Math.round(m.totalEntries * m.existingCoverage);

const KIND_LABEL: Record<ModSummary['langFiles'][number]['kind'], string> = { lang: '언어 파일', patchouli: '안내서', quest: '퀘스트', script: '스크립트' };

function ModRow({ mod, onRemove, busy }: { mod: ModSummary; onRemove: () => void; busy: boolean }) {
  const langs = [...new Set(mod.langFiles.map((l) => l.sourceLang))];
  const kinds = [...new Set(mod.langFiles.map((l) => KIND_LABEL[l.kind]))];
  return (
    <li className="mod-row">
      <div className="mod-main">
        <h3>{mod.name} {mod.pack && <Badge tone="info">모드팩</Badge>}</h3>
        <p className="muted">
          {mod.fileName}
          {mod.version !== 'unknown' && ` · v${mod.version}`}
          {mod.pack?.mcVersion && ` · 마인크래프트 ${mod.pack.mcVersion}`}
        </p>
        {mod.warnings && mod.warnings.length > 0 && (
          <details className="mod-warnings">
            <summary>알아 둘 점 {nf.format(mod.warnings.length)}개</summary>
            <ul>{mod.warnings.slice(0, 20).map((w, i) => <li key={i}>{w}</li>)}</ul>
          </details>
        )}
      </div>
      <dl className="mod-facts">
        <div>
          <dt>로더</dt>
          <dd><Badge>{LOADER_LABEL[mod.loader]}</Badge></dd>
        </div>
        <div>
          <dt>{mod.pack ? '들어 있는 것' : '언어 파일'}</dt>
          <dd>{mod.pack ? kinds.join(', ') || '없음' : <>{mod.langFiles.length}개 <span className="muted">({langs.join(', ') || '없음'})</span></>}</dd>
        </div>
        <div>
          <dt>문장</dt>
          <dd>{nf.format(mod.totalEntries)}개</dd>
        </div>
        <div className="mod-coverage">
          <dt>기존 한국어 번역</dt>
          <dd>
            <ProgressBar value={mod.existingCoverage} max={1} label={`${mod.name} 기존 한국어 번역 비율`} />
            <span>{mod.existingCoverage > 0 ? percent(mod.existingCoverage) : '없음'}</span>
          </dd>
        </div>
      </dl>
      <button className="btn btn-quiet" onClick={onRemove} disabled={busy} aria-label={`${mod.name} 제거`}>
        {busy ? '제거 중…' : '제거'}
      </button>
    </li>
  );
}
