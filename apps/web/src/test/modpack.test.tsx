import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { chunkFiles, fromDrop, toUploads } from '../lib/pickFiles';
import { renderApp, setupMock } from './helpers';

const f = (name: string, content = 'x') => new File([content], name);
const paths = (list: Record<string, File>) => Object.entries(list).map(([path, file]) => ({ path, file }));

describe('폴더 읽기', () => {
  it('모드 jar는 그대로, 번역할 글이 든 파일은 zip 하나로 묶고 나머지는 버린다', async () => {
    const out = await toUploads(paths({
      'My Pack/mods/a.jar': f('a.jar'), 'My Pack/mods/1.20/b.jar': f('b.jar'), 'My Pack/libraries/lib.jar': f('lib.jar'), 'My Pack/tools/tool.jar': f('tool.jar'),
      'My Pack/kubejs/server_scripts/x.js': f('x.js', 'player.tell("Hi there")'), 'My Pack/kubejs/assets/a/lang/en_us.json': f('en_us.json', '{}'),
      'My Pack/config/ftbquests/quests/chapters/c.snbt': f('c.snbt', '{}'), 'My Pack/config/secret.toml': f('secret.toml'),
      'My Pack/saves/w/kubejs/server_scripts/y.js': f('y.js'), 'My Pack/options.txt': f('options.txt'),
    }));
    expect(out.map((x) => x.name)).toEqual(['a.jar', 'b.jar', 'My Pack.zip']);
    const zip = unzipSync(new Uint8Array(await out[2]!.arrayBuffer()));
    expect(Object.keys(zip).sort()).toEqual(['My Pack/config/ftbquests/quests/chapters/c.snbt', 'My Pack/kubejs/assets/a/lang/en_us.json', 'My Pack/kubejs/server_scripts/x.js']);
  });

  it('mods 폴더만 고르면 jar만, 직접 고른 파일은 종류와 상관없이 서버로 보낸다', async () => {
    expect((await toUploads(paths({ 'mods/a.jar': f('a.jar'), 'mods/readme.txt': f('readme.txt') }))).map((x) => x.name)).toEqual(['a.jar']);
    expect((await toUploads(paths({ 'pack.zip': f('pack.zip'), 'note.txt': f('note.txt') }))).map((x) => x.name)).toEqual(['pack.zip', 'note.txt']);
  });

  it('고른 폴더의 이름이 무엇이든 그 안을 읽는다', async () => {
    for (const p of ['Downloads/a.jar', 'versions/a.jar', '.tmp-mods/a.jar', 'backups/mods/a.jar']) {
      expect((await toUploads(paths({ [p]: f('a.jar') }))).length, p).toBe(1);
    }
    expect(await toUploads(paths({ 'My Pack/backups/mods/a.jar': f('a.jar') }))).toEqual([]);
  });

  it('끌어다 놓은 폴더를 끝까지 읽는다', async () => {
    const file = (fullPath: string) => ({ isFile: true, isDirectory: false, name: fullPath.split('/').pop(), fullPath, file: (ok: (x: File) => void) => ok(f(fullPath.split('/').pop()!)) });
    const dir = (fullPath: string, children: unknown[]) => ({
      isFile: false, isDirectory: true, name: fullPath.split('/').pop(), fullPath,
      createReader: () => { const rest = [...children]; return { readEntries: (ok: (x: unknown[]) => void) => ok(rest.splice(0, 2)) }; },
    });
    const root = dir('/P', [dir('/P/mods', [1, 2, 3, 4, 5].map((i) => file(`/P/mods/${i}.jar`))), dir('/P/saves', [file('/P/saves/x.jar')])]);
    const picked = await fromDrop({ items: [{ kind: 'file', webkitGetAsEntry: () => root }], files: [] } as unknown as DataTransfer);
    expect(picked.map((p) => p.path)).toEqual([1, 2, 3, 4, 5].map((i) => `P/mods/${i}.jar`));
  });

  it('업로드를 개수와 크기로 나눈다', () => {
    expect(chunkFiles(Array.from({ length: 45 }, (_, i) => f(`${i}`))).map((c) => c.length)).toEqual([20, 20, 5]);
    expect(chunkFiles([f('a', 'xxxx'), f('b', 'xxxx'), f('c', 'x')], 20, 5).map((c) => c.length)).toEqual([1, 2]);
  });
});

describe('모드팩 화면', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mct.session.v1', JSON.stringify({ providerId: 'claude-cli' }));
    setupMock();
  });
  afterEach(() => vi.restoreAllMocks());

  it('모드팩을 올리면 목록만 있다는 안내가 나오고, 목록을 한 번에 비울 수 있다', async () => {
    const user = userEvent.setup();
    renderApp('#/mods');
    await user.upload(document.getElementById('mod-files') as HTMLInputElement, [f('sky-pack.zip'), f('gears.jar')]);
    const row = (await screen.findByRole('heading', { name: /Sky Pack/ })).closest('li') as HTMLElement;
    expect(within(row).getByText('모드팩')).toBeInTheDocument();
    expect(within(row).getByText(/마인크래프트 1.20.1/)).toBeInTheDocument();
    expect(screen.getByText(/모드 40개는 이름만 적혀 있어요/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '모두 제거' }));
    await user.click(screen.getByRole('button', { name: '네, 비울게요' }));
    expect(await screen.findByText('아직 올린 모드가 없어요')).toBeInTheDocument();
  });

  it('쓸 파일이 없는 폴더는 이유를 알려 준다', async () => {
    renderApp('#/mods');
    await screen.findByText('아직 올린 모드가 없어요');
    const input = document.getElementById('mod-folder') as HTMLInputElement;
    expect(input).toHaveAttribute('webkitdirectory');
    const file = f('photo.png');
    Object.defineProperty(file, 'webkitRelativePath', { value: 'Pictures/photo.png' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByText(/찾지 못했어요/)).toBeInTheDocument();
  });

  it('내보내기: 모드팩의 버전이 먼저 골라지고 모드팩 파일을 따로 받는다', async () => {
    const user = userEvent.setup();
    const { mods } = await api.uploadMods([f('sky-pack.zip')]);
    const { jobId } = await api.createJob({
      uploadIds: mods.map((m) => m.uploadId), provider: { id: 'mock' },
      options: { targetLang: 'ko_kr', mode: 'all', useMemory: true, twoPhase: true, reviewPass: false, batchSize: 40, concurrency: 1 },
    });
    localStorage.setItem('mct.session.v1', JSON.stringify({ providerId: 'claude-cli', jobId }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    renderApp('#/export');
    await waitFor(() => expect(screen.getByLabelText('마인크래프트 버전')).toHaveValue('1.20.1'));
    await user.click(await screen.findByRole('button', { name: /모드팩 파일 다운로드/ }));
    expect(await screen.findByText(/MCT_Korean_Pack_modpack_files.zip/)).toBeInTheDocument();
    expect(click).toHaveBeenCalledOnce();
  });
});
