import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { spawn } from 'cross-spawn';

export type ProcessErrorKind = 'spawn' | 'timeout' | 'aborted' | 'output-limit';

export class ProcessError extends Error {
  constructor(
    public kind: ProcessErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface RunOptions {
  command: string;
  args: string[];
  stdin?: string;
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  maxOutputBytes?: number;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

/** Kill a process and all of its descendants. Windows: taskkill /T /F. */
export function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      const k = nodeSpawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      k.on('error', () => child.kill());
      k.unref();
    } catch {
      child.kill();
    }
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

/**
 * Run an external program. The prompt travels via stdin only. Uses cross-spawn so that
 * Windows .cmd/.bat shims work. Supports timeout + AbortSignal; both kill the whole process tree.
 */
export function runProcess(opts: RunOptions): Promise<RunResult> {
  return new Promise<RunResult>((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new ProcessError('aborted', '작업이 취소되었습니다.'));
      return;
    }
    const maxOut = opts.maxOutputBytes ?? 16 * 1024 * 1024;
    let child: ChildProcess;
    try {
      child = spawn(opts.command, opts.args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      reject(new ProcessError('spawn', `실행 실패: ${(e as Error).message}`));
      return;
    }

    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const fail = (kind: ProcessErrorKind, msg: string) => {
      killTree(child);
      finish(() => reject(new ProcessError(kind, msg)));
    };
    const onAbort = () => fail('aborted', '작업이 취소되었습니다.');
    const timer = setTimeout(() => fail('timeout', `시간 초과(${Math.round(opts.timeoutMs / 1000)}초)`), opts.timeoutMs);
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      bytes += Buffer.byteLength(d);
      if (bytes > maxOut) return fail('output-limit', '출력이 너무 큽니다.');
      stdout += d;
    });
    child.stderr?.on('data', (d: string) => {
      if (stderr.length < 64 * 1024) stderr += d;
    });
    child.on('error', (e: NodeJS.ErrnoException) => {
      fail('spawn', e.code === 'ENOENT' ? `실행 파일을 찾을 수 없습니다: ${opts.command}` : `실행 실패: ${e.message}`);
    });
    child.on('close', (code) => finish(() => resolve({ stdout, stderr, code })));

    child.stdin?.on('error', () => {
      /* EPIPE when the child exits early; surfaced via exit code */
    });
    child.stdin?.end(opts.stdin ?? '');
  });
}
