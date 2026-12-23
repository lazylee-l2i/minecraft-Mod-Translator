import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp, seedFinishedJob, setupMock } from './helpers';
import { mockConfig } from '../api/mock';

beforeEach(() => setupMock());

describe('엔진 화면', () => {
  it('구독형 도구와 API 엔진을 나눠 보여 주고, 미설치 도구는 설치 안내와 함께 비활성화한다', async () => {
    renderApp('#/engine');
    expect(await screen.findByText('구독형 도구')).toBeInTheDocument();
    expect(screen.getByText('API 엔진')).toBeInTheDocument();
    const codex = screen.getByRole('radio', { name: /Codex CLI/ });
    expect(codex).toBeDisabled();
    expect(screen.getByText(/npm i -g @openai\/codex/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Claude Code/ })).toBeEnabled();
    expect(screen.getByText('추천')).toBeInTheDocument();
  });

  it('CLI를 고르면 구독 사용량 안내가 나오고 다음 단계가 열린다', async () => {
    const user = userEvent.setup();
    renderApp('#/engine');
    const claude = await screen.findByRole('radio', { name: /Claude Code/ });
    const next = screen.getByRole('button', { name: /다음: 모드 올리기/ });
    expect(next).toBeDisabled();
    await user.click(claude);
    expect(screen.getByText(/구독 사용량을 사용합니다\. 번역량/)).toBeInTheDocument();
    expect(next).toBeEnabled();
    await user.click(next);
    expect(await screen.findByRole('heading', { name: '번역할 모드나 모드팩을 올리세요' })).toBeInTheDocument();
  });

  it('API 엔진은 키가 있어야 진행할 수 있고, 키를 파일에 저장하지 않는다고 안내한다', async () => {
    const user = userEvent.setup();
    renderApp('#/engine');
    await user.click(await screen.findByRole('radio', { name: /Anthropic/ }));
    expect(screen.getByText(/키는 파일에 저장하지 않아요/)).toBeInTheDocument();
    const next = screen.getByRole('button', { name: /다음: 모드 올리기/ });
    expect(next).toBeDisabled();
    await user.type(screen.getByLabelText('API 키'), 'sk-test');
    expect(next).toBeEnabled();
    expect(localStorage.getItem('mct.session.v1') ?? '').not.toContain('sk-test');
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));
    expect(await screen.findByText(/연결됐어요/)).toBeInTheDocument();
    expect(screen.getByText('철 검')).toBeInTheDocument();
  });

  it('모델 목록을 불러와 입력 후보로 제공한다', async () => {
    const user = userEvent.setup();
    renderApp('#/engine');
    await user.click(await screen.findByRole('radio', { name: /Claude Code/ }));
    await user.click(screen.getByRole('button', { name: '모델 목록 불러오기' }));
    expect(await screen.findByText(/모델 3개를 찾았어요/)).toBeInTheDocument();
  });
});

describe('모드 화면', () => {
  it('올린 jar가 목록에 나오고 제거할 수 있으며, 거부된 파일은 이유와 함께 알린다', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mct.session.v1', JSON.stringify({ providerId: 'claude-cli' }));
    renderApp('#/mods');
    expect(await screen.findByText('아직 올린 모드가 없어요')).toBeInTheDocument();
    await user.upload(document.getElementById('mod-files') as HTMLInputElement, [
      new File(['x'], 'iron-chests.jar'),
      new File(['x'], 'broken-mod.jar'),
    ]);
    expect(await screen.findByRole('heading', { name: 'Iron Chests' })).toBeInTheDocument();
    expect(screen.getByText(/1개 파일은 건너뛰었어요/)).toBeInTheDocument();
    expect(screen.getByText(/모드 정보를 읽을 수 없는/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Iron Chests 제거' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Iron Chests' })).not.toBeInTheDocument());
  });
});

describe('리뷰 화면', () => {
  it('문제 있는 항목을 먼저 보여 주고 Enter로 인라인 수정을 저장한다', async () => {
    const user = userEvent.setup();
    await seedFinishedJob();
    renderApp('#/review');
    const table = await screen.findByRole('table');
    expect(screen.getByRole('button', { name: /문제 있는 것만/ })).toHaveAttribute('aria-pressed', 'true');
    const row = within(table).getByText('alpha_craft.tooltip.line_37').closest('tr') as HTMLElement;
    expect(within(row).getByText('확인 필요')).toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: /line_37 번역 수정/ }));
    const box = within(row).getByRole('textbox');
    await user.clear(box);
    await user.type(box, '주변 몹에게 %d의 피해를 줍니다.{Enter}');
    expect(await screen.findByText(/저장했어요: alpha_craft.tooltip.line_37/)).toBeInTheDocument();
  });

  it('원문의 플레이스홀더가 빠지면 경고하고, Esc로 취소하면 저장하지 않는다', async () => {
    const user = userEvent.setup();
    await seedFinishedJob();
    renderApp('#/review');
    const table = await screen.findByRole('table');
    const row = within(table).getByText('alpha_craft.tooltip.line_37').closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: /번역 수정/ }));
    // the seeded flagged translation already dropped %d
    expect(within(row).getByRole('alert')).toHaveTextContent(/%d 이\(가\) 빠졌어요/);
    const box = within(row).getByRole('textbox');
    await user.clear(box);
    await user.type(box, '피해를 줍니다 %d');
    expect(within(row).queryByRole('alert')).not.toBeInTheDocument();
    await user.clear(box);
    await user.type(box, '그냥 문장');
    expect(within(row).getByRole('alert')).toHaveTextContent('%d');
    expect(within(row).getByRole('button', { name: '그래도 저장' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(within(row).queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/저장했어요/)).not.toBeInTheDocument();
    expect(within(row).getByText('확인 필요')).toBeInTheDocument();
  });

  it('선택한 항목을 다시 번역하면 진행 화면으로 이동한다', async () => {
    const user = userEvent.setup();
    await seedFinishedJob();
    renderApp('#/review');
    const table = await screen.findByRole('table');
    const row = within(table).getByText('alpha_craft.tooltip.line_37').closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /선택한 문장 다시 번역 \(1\)/ }));
    expect(await screen.findByRole('heading', { name: /번역하는 중이에요|번역이 끝났어요/ })).toBeInTheDocument();
  });

  it('현재 필터 전체 다시 번역은 확인을 거쳐 진행 화면으로 이동한다', async () => {
    const user = userEvent.setup();
    await seedFinishedJob();
    renderApp('#/review');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: /현재 필터 전체 다시 번역/ }));
    expect(screen.getByText(/문장을 다시 번역할까요/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '네, 다시 번역' }));
    expect(await screen.findByRole('heading', { name: /번역하는 중이에요|번역이 끝났어요/ })).toBeInTheDocument();
  });

  it('문제 필터에서 검색 결과가 없으면 전체에서 찾기를 안내한다', async () => {
    const user = userEvent.setup();
    await seedFinishedJob();
    renderApp('#/review');
    await screen.findByRole('table');
    await user.type(screen.getByLabelText('검색'), 'Mana Crystal 3');
    await user.click(await screen.findByRole('button', { name: /전체에서 찾기/ }, { timeout: 3000 }));
    expect(await screen.findByText('item.alpha_craft.thing_3')).toBeInTheDocument();
  });

  it('긴 목록은 100개씩 서버 페이지로 나눠 보여 준다', async () => {
    const user = userEvent.setup();
    await seedFinishedJob();
    renderApp('#/review');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: /^전체/ }));
    await waitFor(() => expect(screen.getByText(/1–100 \/ 총 [\d,]+개/)).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /다음 100개/ }));
    await waitFor(() => expect(screen.getByText(/101–200 \//)).toBeInTheDocument());
  });
});

describe('진행과 내보내기', () => {
  it('SSE로 끝난 작업의 상태를 복원해 보여 주고 리뷰로 넘어갈 수 있다', async () => {
    await seedFinishedJob();
    renderApp('#/progress');
    expect(await screen.findByRole('heading', { name: '번역이 끝났어요' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /다음: 결과 검토하기/ })).toBeEnabled();
    expect(await screen.findByText(/모든 번역이 끝났어요/)).toBeInTheDocument(); // restored from recentLogs
  });

  it('내보내기에서 직접 입력을 고르면 pack_format 입력칸이 나온다', async () => {
    const user = userEvent.setup();
    await seedFinishedJob();
    renderApp('#/export');
    const select = await screen.findByLabelText('마인크래프트 버전');
    await waitFor(() => expect(select).toHaveValue('1.21.4'));
    await user.selectOptions(select, '__custom__');
    const download = screen.getByRole('button', { name: /리소스팩 다운로드/ });
    expect(download).toBeDisabled();
    await user.type(screen.getByLabelText(/팩 형식 번호/), '48');
    expect(download).toBeEnabled();
  });
});

describe('재번역 후 내보내기', () => {
  it('재번역이 끝나면 내보내기 화면이 오래된 running 상태 대신 완료 상태를 보여 준다', async () => {
    const user = userEvent.setup();
    const jobId = await seedFinishedJob();
    const { api } = await import('../api/client');
    mockConfig.tickMs = 120;
    renderApp('#/review', Infinity); // cached job state must be refreshed by SSE, not by staleness
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: /현재 필터 전체 다시 번역/ }));
    await user.click(screen.getByRole('button', { name: '네, 다시 번역' }));
    expect(await screen.findByRole('heading', { name: '번역이 끝났어요' }, { timeout: 5000 })).toBeInTheDocument();
    expect((await api.job(jobId)).status).toBe('completed');
    await user.click(screen.getByRole('button', { name: /다음: 결과 검토하기/ }));
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: /다음: 리소스팩 내보내기/ }));
    await screen.findByLabelText('마인크래프트 버전');
    expect(screen.queryByText('번역이 아직 끝나지 않았어요')).not.toBeInTheDocument();
  });
});

describe('빈 상태', () => {
  it('작업이 없으면 잠긴 단계 대신 안내를 보여 준다', async () => {
    renderApp('#/engine');
    await screen.findByText('구독형 도구');
    expect(screen.getByRole('button', { name: /진행/ })).toHaveAttribute('aria-disabled', 'true');
  });
});
