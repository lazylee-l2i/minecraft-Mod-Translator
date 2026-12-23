import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, errorMessage, saveBlob } from '../api/client';
import { nf } from '../lib/format';
import { EmptyState, Notice, ScreenHead, Spinner } from '../components/ui';

const CUSTOM = '__custom__';

export function ExportScreen({ jobId, onReview, onRestart }: { jobId: string | null; onReview: () => void; onRestart: () => void }) {
  if (!jobId) {
    return (
      <section aria-labelledby="screen-title">
        <ScreenHead title="리소스팩 내보내기" />
        <EmptyState title="내보낼 번역이 아직 없어요" action={<button className="btn btn-primary" onClick={onRestart}>번역 시작하러 가기</button>}>
          번역을 마치면 마인크래프트에 바로 넣을 수 있는 리소스팩(.zip)을 만들어 드려요.
        </EmptyState>
      </section>
    );
  }
  return <ExportView jobId={jobId} onReview={onReview} />;
}

function ExportView({ jobId, onReview }: { jobId: string; onReview: () => void }) {
  const job = useQuery({ queryKey: ['job', jobId], queryFn: () => api.job(jobId) });
  const versions = useQuery({ queryKey: ['versions'], queryFn: api.versions });
  const [version, setVersion] = useState('');
  const [packFormat, setPackFormat] = useState('');
  const [packName, setPackName] = useState('MCT_Korean_Pack');
  const [includeFailed, setIncludeFailed] = useState(false);

  useEffect(() => {
    if (!version && versions.data?.[0]) setVersion(versions.data[0].version);
  }, [versions.data, version]);

  const chosen = versions.data?.find((v) => v.version === version);
  const custom = version === CUSTOM;
  const formatNumber = Number(packFormat);
  const customInvalid = custom && (!Number.isInteger(formatNumber) || formatNumber < 1);

  const exportMut = useMutation({
    mutationFn: () =>
      api.exportPack({
        jobId,
        mcVersion: custom ? undefined : version,
        packFormat: custom ? formatNumber : undefined,
        packName: packName.trim() || undefined,
        includeFailed,
      }),
    onSuccess: saveBlob,
  });

  const counts = job.data?.counts;
  const failed = counts?.failed ?? 0;
  const running = job.data?.status === 'running' || job.data?.status === 'queued';

  return (
    <section aria-labelledby="screen-title">
      <ScreenHead title="리소스팩으로 내보내세요" lead="만들어진 .zip 파일을 마인크래프트의 resourcepacks 폴더에 넣으면 한국어로 보여요." />

      {running && <Notice tone="warn" title="번역이 아직 끝나지 않았어요">지금 내보내면 번역된 부분까지만 들어가요.</Notice>}
      {(job.isPending || versions.isPending) && <Spinner label="내보내기 정보를 불러오는 중이에요" />}
      {versions.isError && (
        <Notice tone="bad" title="마인크래프트 버전 목록을 불러오지 못했어요" action={<button className="btn" onClick={() => versions.refetch()}>다시 시도</button>}>
          {errorMessage(versions.error)} 아래에서 팩 형식 번호를 직접 입력해도 돼요.
        </Notice>
      )}

      <div className="options-layout">
        <div className="panel">
          <div className="field">
            <label htmlFor="mc-version">마인크래프트 버전</label>
            <select id="mc-version" value={version} onChange={(e) => setVersion(e.target.value)}>
              {versions.data?.map((v) => (
                <option key={v.version} value={v.version}>{v.version} (팩 형식 {v.packFormat}{v.legacyLang ? ', 옛 .lang 방식' : ''})</option>
              ))}
              <option value={CUSTOM}>목록에 없어요, 직접 입력</option>
            </select>
            {chosen?.legacyLang && <p className="hint">1.12 이하 버전은 옛 방식(.lang) 파일로 저장해요.</p>}
          </div>

          {custom && (
            <div className="field">
              <label htmlFor="pack-format">팩 형식 번호 (pack_format)</label>
              <input id="pack-format" type="number" inputMode="numeric" min={1} value={packFormat} onChange={(e) => setPackFormat(e.target.value)} aria-invalid={customInvalid && packFormat !== '' ? true : undefined} />
              <p className="hint">버전을 모를 때만 입력하세요. 마인크래프트 위키의 ‘Pack format’ 표에서 확인할 수 있어요.</p>
            </div>
          )}

          <div className="field">
            <label htmlFor="pack-name">리소스팩 이름</label>
            <input id="pack-name" value={packName} onChange={(e) => setPackName(e.target.value)} />
          </div>

          <label className="choice">
            <input type="checkbox" checked={includeFailed} onChange={(e) => setIncludeFailed(e.target.checked)} />
            <span>
              <strong>번역에 실패한 문장도 넣기{failed > 0 ? ` (${nf.format(failed)}개)` : ''}</strong>
              <span className="desc">끄면 실패한 문장은 빠지고 게임에서 영어로 보여요. 켜면 비어 있거나 불완전한 번역이 들어갈 수 있어요.</span>
            </span>
          </label>
        </div>

        <aside className="panel summary" aria-label="내보내기 요약">
          <h3>들어가는 내용</h3>
          {counts ? (
            <dl className="facts">
              <div><dt>번역됨</dt><dd>{nf.format(counts.translated + counts.memory + counts.human + counts.existing)}개</dd></div>
              <div><dt>확인 필요</dt><dd>{nf.format(counts.flagged)}개</dd></div>
              <div><dt>실패</dt><dd>{nf.format(failed)}개</dd></div>
            </dl>
          ) : (
            <p className="muted">불러오는 중…</p>
          )}
          {failed > 0 && <p className="hint">실패한 문장은 ‘결과 검토’에서 직접 고치거나 다시 번역할 수 있어요.</p>}
          {exportMut.isError && <Notice tone="bad" title="만들지 못했어요">{errorMessage(exportMut.error)}</Notice>}
          {exportMut.isSuccess && <Notice tone="good" title="다운로드를 시작했어요">{exportMut.data.fileName} 파일을 resourcepacks 폴더에 넣어 주세요.</Notice>}
          <button className="btn btn-primary btn-wide" disabled={exportMut.isPending || !version || customInvalid || !job.data} onClick={() => exportMut.mutate()}>
            {exportMut.isPending ? '만드는 중…' : '리소스팩 다운로드 (.zip)'}
          </button>
        </aside>
      </div>

      <footer className="screen-foot">
        <button className="btn btn-quiet" onClick={onReview}>이전: 결과 검토</button>
        <span />
      </footer>
    </section>
  );
}
