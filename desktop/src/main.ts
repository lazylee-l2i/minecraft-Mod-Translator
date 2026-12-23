/**
 * Desktop shell: runs the same server as the web version inside this process and shows its UI in a window.
 * Everything about translation lives in apps/server and apps/web; only window behaviour belongs here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, Menu, session, shell, type MenuItemConstructorOptions } from 'electron';
import { buildApp, type BuiltApp } from '../../apps/server/src/app';

const TITLE = '마인크래프트 모드 번역기';
/** Fixed so that saved choices (localStorage is per origin) survive a restart. Differs from the web version's 4317. */
const PREFERRED_PORT = 43170;

let server: BuiltApp | undefined;
let win: BrowserWindow | undefined;
let origin = '';

async function startServer(): Promise<void> {
  server = await buildApp({ port: PREFERRED_PORT, devOrigins: false, uploadsDir: path.join(app.getPath('userData'), 'uploads') });
  try {
    await server.app.listen({ host: '127.0.0.1', port: PREFERRED_PORT });
  } catch (e) {
    if (!['EADDRINUSE', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    await server.app.listen({ host: '127.0.0.1', port: 0 });
  }
  const addr = server.app.server.address();
  if (!addr || typeof addr !== 'object') throw new Error('서버 주소를 확인할 수 없습니다.');
  origin = `http://127.0.0.1:${addr.port}`;
}

function openExternal(url: string): void {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

type SaveKind = 'resourcepack' | 'modpack' | 'other';
const saveKind = (fileName: string): SaveKind =>
  !/\.zip$/i.test(fileName) ? 'other' : /_modpack_files\.zip$/i.test(fileName) ? 'modpack' : 'resourcepack';
const SAVE_TEXT: Record<SaveKind, { title: string; filter?: string }> = {
  resourcepack: { title: '리소스팩을 저장할 폴더를 고르세요', filter: '리소스팩' },
  modpack: { title: '모드팩 파일을 저장할 폴더를 고르세요', filter: '모드팩 파일' },
  other: { title: '저장할 폴더를 고르세요' },
};

/** Resource packs go straight to the game folder when it exists; everything else to Downloads. */
function defaultSaveDir(kind: SaveKind): string {
  if (kind === 'resourcepack') {
    const packs = path.join(app.getPath('appData'), '.minecraft', 'resourcepacks');
    if (fs.existsSync(packs)) return packs;
  }
  return app.getPath('downloads');
}

function handleDownloads(): void {
  session.defaultSession.on('will-download', (_e, item) => {
    const name = item.getFilename();
    const ext = path.extname(name).slice(1);
    const kind = saveKind(name);
    item.setSaveDialogOptions({
      title: SAVE_TEXT[kind].title,
      defaultPath: path.join(defaultSaveDir(kind), name),
      filters: ext ? [{ name: SAVE_TEXT[kind].filter ?? ext.toUpperCase(), extensions: [ext] }] : [],
    });
    item.once('done', (_ev, state) => {
      if (state === 'cancelled' || !win) return;
      if (state !== 'completed') {
        void dialog.showMessageBox(win, { type: 'error', title: TITLE, message: '파일을 저장하지 못했어요.', detail: '다른 폴더를 골라 다시 시도해 주세요.' });
        return;
      }
      const saved = item.getSavePath();
      const inGame = path.basename(path.dirname(saved)).toLowerCase() === 'resourcepacks';
      void dialog
        .showMessageBox(win, {
          type: 'info',
          title: TITLE,
          message: '저장했어요.',
          detail:
            kind === 'modpack'
              ? `${saved}\n\n모드팩 폴더(mods 폴더가 있는 곳)에 압축을 풀고 덮어써 주세요.`
              : inGame
                ? `${saved}\n\n게임의 설정 → 리소스 팩에서 켜 주세요.`
                : saved,
          buttons: ['확인', '폴더 열기'],
          defaultId: 0,
          cancelId: 0,
        })
        .then((r) => {
          if (r.response === 1) shell.showItemInFolder(saved);
        });
    });
  });
}

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: '편집',
      submenu: [
        { role: 'undo', label: '실행 취소' },
        { role: 'redo', label: '다시 실행' },
        { type: 'separator' },
        { role: 'cut', label: '잘라내기' },
        { role: 'copy', label: '복사' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'selectAll', label: '모두 선택' },
      ],
    },
    {
      label: '보기',
      submenu: [
        { role: 'zoomIn', label: '크게', accelerator: 'CmdOrCtrl+=' },
        { role: 'zoomOut', label: '작게' },
        { role: 'resetZoom', label: '원래 크기' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '전체 화면' },
      ],
    },
    {
      label: '도움말',
      submenu: [
        { label: '사용 방법', click: () => openExternal('https://github.com/lazylee-l2i/minecraft-Mod-Translator#readme') },
        { label: '문제 알리기', click: () => openExternal('https://github.com/lazylee-l2i/minecraft-Mod-Translator/issues') },
        { type: 'separator' },
        { label: '번역 기록 폴더 열기', click: () => server && void shell.openPath(server.cfg.dataDir) },
        { label: `버전 ${app.getVersion()}`, enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 420,
    minHeight: 560,
    show: false,
    title: TITLE,
    backgroundColor: '#eceee9',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  // Also covers a .jar dropped outside the drop zone, which would otherwise replace the page.
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(`${origin}/`)) return;
    e.preventDefault();
    openExternal(url);
  });
  win.on('close', (e) => {
    if (!win || !server?.jobs.hasActive()) return;
    const answer = dialog.showMessageBoxSync(win, {
      type: 'question',
      title: TITLE,
      message: '아직 번역하는 중이에요. 그래도 끌까요?',
      detail: '지금까지 번역한 문장은 저장되어 있어서, 다음에 다시 시작하면 이어서 번역해요.',
      buttons: ['계속 번역하기', '끄기'],
      defaultId: 0,
      cancelId: 0,
    });
    if (answer === 0) e.preventDefault();
  });
  win.on('closed', () => {
    win = undefined;
  });
  void win.loadURL(origin);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('window-all-closed', () => app.quit());

  let closing = false;
  app.on('will-quit', (e) => {
    if (closing || !server) return;
    e.preventDefault();
    closing = true;
    // Give running translations a moment to stop, but never hang on exit.
    const timeout = new Promise((r) => setTimeout(r, 4000));
    void Promise.race([server.app.close().catch(() => {}), timeout]).then(() => app.exit(0));
  });

  void app
    .whenReady()
    .then(async () => {
      session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
      await startServer();
      buildMenu();
      handleDownloads();
      createWindow();
    })
    .catch((e: Error) => {
      dialog.showErrorBox(TITLE, `번역기를 시작하지 못했습니다.\n\n${e.message}`);
      app.exit(1);
    });
}
