import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderConfig, ProviderId } from '@mct/shared';
import { ProcessError, runProcess, type RunResult } from '../util/proc';
import { ProviderError } from '../util/errors';
import { redact, validModel, type DetectResult, type Prompt, type TranslationProvider } from './types';

export interface Invocation {
  args: string[];
  stdin: string;
  /** called with the temp working dir path; may read output files */
  parse(res: RunResult, dir: string): string;
}

export interface CliSpec {
  id: ProviderId;
  label: string;
  binName: string;
  override?: string;
  installHint: string;
  defaultModel?: string;
  staticModels: string[];
  timeoutMs: number;
  build(cfg: ProviderConfig, prompt: Prompt, dir: string): Invocation;
}

const AUTH_RE = /log ?in|not logged|unauthori[sz]ed|authenticat|api key|credential|sign in|auth/i;

function candidates(spec: CliSpec): string[] {
  if (spec.override) return [spec.override];
  const list = [spec.binName];
  const home = os.homedir();
  if (process.platform === 'win32') {
    list.push(path.join(home, '.local', 'bin', `${spec.binName}.exe`));
    const appdata = process.env.APPDATA;
    if (appdata) list.push(path.join(appdata, 'npm', `${spec.binName}.cmd`));
  } else {
    list.push(path.join(home, '.local', 'bin', spec.binName));
  }
  return list;
}

export class CliProvider implements TranslationProvider {
  kind = 'cli' as const;
  needsApiKey = false;
  supportsBaseUrl = false;
  defaultConcurrency = 1;
  private resolved?: string;

  constructor(private spec: CliSpec) {}

  get id() {
    return this.spec.id;
  }
  get label() {
    return this.spec.label;
  }
  get defaultModel() {
    return this.spec.defaultModel;
  }

  private async tempDir(): Promise<string> {
    return fs.promises.mkdtemp(path.join(os.tmpdir(), 'mct-cli-'));
  }

  async detect(): Promise<DetectResult> {
    const dir = await this.tempDir();
    try {
      for (const cmd of candidates(this.spec)) {
        if (cmd !== this.spec.binName && path.isAbsolute(cmd) && !fs.existsSync(cmd)) continue;
        try {
          const r = await runProcess({ command: cmd, args: ['--version'], cwd: dir, timeoutMs: 15_000 });
          if (r.code === 0) {
            this.resolved = cmd;
            const version = (r.stdout.trim() || r.stderr.trim()).split(/\r?\n/)[0]?.slice(0, 100);
            return { available: true, version };
          }
        } catch (e) {
          if (!(e instanceof ProcessError) || e.kind === 'aborted') throw e;
        }
      }
      this.resolved = undefined;
      return { available: false, detail: this.spec.installHint };
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  }

  async listModels(): Promise<string[]> {
    return [...this.spec.staticModels];
  }

  async translate(prompt: Prompt, cfg: ProviderConfig, signal?: AbortSignal): Promise<string> {
    if (!validModel(cfg.model)) throw new ProviderError('모델 이름에 허용되지 않는 문자가 있습니다.', true);
    if (!this.resolved) {
      const d = await this.detect();
      if (!d.available) throw new ProviderError(d.detail ?? `${this.spec.label}을(를) 찾을 수 없습니다.`, true);
    }
    const dir = await this.tempDir();
    try {
      const inv = this.spec.build(cfg, prompt, dir);
      let res: RunResult;
      try {
        res = await runProcess({
          command: this.resolved!,
          args: inv.args,
          stdin: inv.stdin,
          cwd: dir,
          timeoutMs: this.spec.timeoutMs,
          signal,
        });
      } catch (e) {
        if (e instanceof ProcessError) {
          if (e.kind === 'aborted') {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
          }
          throw new ProviderError(`${this.spec.label}: ${e.message}`, e.kind === 'spawn');
        }
        throw e;
      }
      if (res.code !== 0) {
        const tail = redact((res.stderr || res.stdout).trim().slice(-600));
        const auth = AUTH_RE.test(tail);
        throw new ProviderError(
          `${this.spec.label} 실행 실패(종료 코드 ${res.code})${auth ? ' - 로그인/인증 상태를 확인하세요' : ''}: ${tail}`,
          auth,
        );
      }
      return inv.parse(res, dir);
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  }
}

const CLAUDE_SYSTEM =
  'You are a text translation engine. Follow the instructions in the user message exactly and output only the requested result.';

function stripTrailing(s: string): string {
  return s.replace(/\s+$/, '');
}

export function claudeSpec(override: string | undefined, timeoutMs: number): CliSpec {
  return {
    id: 'claude-cli',
    label: 'Claude Code (구독)',
    binName: 'claude',
    override,
    installHint:
      'Claude Code가 설치되어 있지 않습니다. https://claude.com/product/claude-code 에서 설치한 뒤 터미널에서 `claude`를 실행해 로그인하세요.',
    defaultModel: undefined,
    staticModels: ['sonnet', 'opus', 'haiku', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'],
    timeoutMs,
    build(cfg, prompt) {
      // flags verified with `claude --help` (v2.1.x): -p, --output-format json, --tools "" (no tools),
      // --no-session-persistence, --safe-mode (no hooks/CLAUDE.md/plugins/MCP), --system-prompt.
      const args = [
        '-p',
        '--output-format',
        'json',
        '--no-session-persistence',
        '--safe-mode',
        '--disable-slash-commands',
        '--system-prompt',
        CLAUDE_SYSTEM,
      ];
      if (cfg.model) args.push('--model', cfg.model);
      args.push('--tools', '');
      return {
        args,
        stdin: `${prompt.system}\n\n${prompt.user}`,
        parse(res) {
          let data: unknown;
          try {
            data = JSON.parse(res.stdout);
          } catch {
            throw new ProviderError('Claude Code 출력(JSON)을 해석할 수 없습니다.');
          }
          const items = Array.isArray(data) ? data : [data];
          const result = items.find((x) => x && typeof x === 'object' && (x as { type?: string }).type === 'result') as
            | { is_error?: boolean; result?: string; subtype?: string }
            | undefined;
          if (!result) throw new ProviderError('Claude Code 응답에 result가 없습니다.');
          if (result.is_error) {
            const msg = redact(String(result.result ?? result.subtype ?? 'error')).slice(0, 400);
            throw new ProviderError(`Claude Code 오류: ${msg}`, AUTH_RE.test(msg));
          }
          return String(result.result ?? '');
        },
      };
    },
  };
}

export function codexSpec(override: string | undefined, timeoutMs: number): CliSpec {
  return {
    id: 'codex-cli',
    label: 'OpenAI Codex (구독)',
    binName: 'codex',
    override,
    installHint:
      'Codex CLI가 설치되어 있지 않습니다. `npm i -g @openai/codex` 로 설치한 뒤 터미널에서 `codex`를 실행해 ChatGPT 계정으로 로그인하세요.',
    staticModels: [],
    timeoutMs,
    build(cfg, prompt, dir) {
      // `codex exec -` reads the prompt from stdin; -o writes the final assistant message to a file.
      const out = path.join(dir, 'last-message.txt');
      const args = [
        'exec',
        '--skip-git-repo-check',
        '--ephemeral',
        '--sandbox',
        'read-only',
        '--color',
        'never',
        '--output-last-message',
        out,
      ];
      if (cfg.model) args.push('--model', cfg.model);
      args.push('-');
      return {
        args,
        stdin: `${prompt.system}\n\n${prompt.user}`,
        parse(res) {
          if (fs.existsSync(out)) return stripTrailing(fs.readFileSync(out, 'utf8'));
          if (res.stdout.trim()) return stripTrailing(res.stdout);
          throw new ProviderError('Codex CLI가 최종 메시지를 출력하지 않았습니다.');
        },
      };
    },
  };
}

export function geminiSpec(override: string | undefined, timeoutMs: number): CliSpec {
  return {
    id: 'gemini-cli',
    label: 'Gemini CLI (구독)',
    binName: 'gemini',
    override,
    installHint:
      'Gemini CLI가 설치되어 있지 않습니다. `npm i -g @google/gemini-cli` 로 설치한 뒤 터미널에서 `gemini`를 실행해 Google 계정으로 로그인하세요.',
    staticModels: ['auto', 'pro', 'flash', 'flash-lite'],
    timeoutMs,
    build(cfg, prompt) {
      // stdin content is appended to the -p text in headless mode; JSON output has a `response` field.
      const args = ['-p', 'Follow the instructions provided on stdin. Output only the requested result.', '--output-format', 'json'];
      if (cfg.model) args.push('--model', cfg.model);
      return {
        args,
        stdin: `${prompt.system}\n\n${prompt.user}`,
        parse(res) {
          let data: { response?: unknown; error?: { message?: string } };
          try {
            data = JSON.parse(res.stdout);
          } catch {
            throw new ProviderError('Gemini CLI 출력(JSON)을 해석할 수 없습니다.');
          }
          if (data.error) throw new ProviderError(`Gemini CLI 오류: ${redact(String(data.error.message ?? '')).slice(0, 400)}`);
          if (typeof data.response !== 'string') throw new ProviderError('Gemini CLI 응답에 response가 없습니다.');
          return data.response;
        },
      };
    },
  };
}
