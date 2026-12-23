import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CliProvider, claudeSpec, codexSpec, geminiSpec } from '../src/providers/cli';
import { buildTranslatePrompt, INPUT_MARK } from '../src/quality/prompt';
import { ProviderError } from '../src/util/errors';
import { killTree, runProcess, ProcessError } from '../src/util/proc';
import { tmpDir } from './helpers';

/** Fake claude/codex/gemini: node script + (Windows .cmd | POSIX sh) wrapper. Behaviour via FAKE_* env. */
const FAKE = `
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('fake-cli 1.2.3'); process.exit(0); }
let stdin = ''; for await (const c of process.stdin) stdin += c;
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args, stdin, cwd: process.cwd() }));
const kind = process.env.FAKE_KIND, mode = process.env.FAKE_MODE ?? 'ok';
if (mode === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  fs.writeFileSync(process.env.FAKE_PIDS, JSON.stringify({ self: process.pid, child: child.pid }));
  setInterval(() => {}, 1000);
} else if (mode === 'fail') {
  console.error(process.env.FAKE_STDERR ?? 'something broke'); process.exit(3);
} else {
  const at = stdin.lastIndexOf('${INPUT_MARK}');
  const input = JSON.parse(stdin.slice(at + ${INPUT_MARK.length}));
  const out = JSON.stringify(Object.fromEntries(Object.entries(input).map(([k, v]) => [k, '[KO] ' + v])));
  if (kind === 'claude') console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: mode === 'claude-error', result: mode === 'claude-error' ? 'Not logged in' : out }));
  else if (kind === 'gemini') console.log(JSON.stringify(mode === 'gemini-error' ? { error: { message: 'quota' } } : { response: out, stats: {} }));
  else if (kind === 'codex') {
    const i = args.findIndex((a) => a === '-o' || a === '--output-last-message');
    fs.writeFileSync(args[i + 1], out + '\\n');
    console.log('codex progress noise');
  }
}
`;

let dir: string;
let bin: string;
const logFile = () => path.join(dir, 'log.json');
const pidFile = () => path.join(dir, 'pids.json');
const readLog = () => JSON.parse(fs.readFileSync(logFile(), 'utf8')) as { args: string[]; stdin: string; cwd: string };

beforeAll(() => {
  dir = tmpDir('mct-fake-');
  fs.writeFileSync(path.join(dir, 'fake.mjs'), FAKE);
  if (process.platform === 'win32') {
    bin = path.join(dir, 'fakecli.cmd');
    fs.writeFileSync(bin, `@echo off\r\n"${process.execPath}" "%~dp0fake.mjs" %*\r\n`);
  } else {
    bin = path.join(dir, 'fakecli.sh');
    fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake.mjs" "$@"\n`, { mode: 0o755 });
  }
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  process.env.FAKE_LOG = logFile();
  process.env.FAKE_PIDS = pidFile();
  delete process.env.FAKE_MODE;
  fs.rmSync(logFile(), { force: true });
  fs.rmSync(pidFile(), { force: true });
});

const prompt = buildTranslatePrompt({
  modName: 'M', modId: 'm', sourceLang: 'en_us', targetLang: 'ko_kr', styleGuide: 'sg', glossary: [],
  items: { 'item.m.a': 'Apple ⟦0⟧', 'k.quote': 'He said "hi" & left' },
});
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitFor(fn: () => boolean, ms = 8000) {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('claude-cli', () => {
  it('detect() reports the version; missing binary gives an install hint', async () => {
    process.env.FAKE_KIND = 'claude';
    const ok = await new CliProvider(claudeSpec(bin, 10_000)).detect();
    expect(ok).toEqual({ available: true, version: 'fake-cli 1.2.3' });
    const missing = await new CliProvider(claudeSpec(path.join(dir, 'nope-not-here'), 10_000)).detect();
    expect(missing.available).toBe(false);
    expect(missing.detail).toContain('claude');
  });

  it('sends the prompt on stdin, only fixed flags in argv, runs in a temp cwd, parses result JSON', async () => {
    process.env.FAKE_KIND = 'claude';
    const p = new CliProvider(claudeSpec(bin, 10_000));
    const out = await p.translate(prompt, { id: 'claude-cli', model: 'claude-haiku-5-5' });
    expect(JSON.parse(out)['item.m.a']).toBe('[KO] Apple ⟦0⟧');
    const log = readLog();
    expect(log.args).toEqual([
      '-p', '--output-format', 'json', '--no-session-persistence', '--safe-mode', '--disable-slash-commands',
      '--system-prompt', expect.stringContaining('translation engine'), '--model', 'claude-haiku-5-5', '--tools', '',
    ]);
    expect(log.stdin).toContain('NON-NEGOTIABLE RULES');
    expect(log.stdin).toContain('He said \\"hi\\" & left');
    expect(log.args.join(' ')).not.toContain('Apple');
    expect(path.basename(log.cwd)).toMatch(/^mct-cli-/);
    expect(path.resolve(log.cwd)).not.toBe(path.resolve(process.cwd()));
    expect(fs.existsSync(log.cwd)).toBe(false); // cleaned up
  });

  it('omits --model when none is chosen; rejects unsafe model names', async () => {
    process.env.FAKE_KIND = 'claude';
    const p = new CliProvider(claudeSpec(bin, 10_000));
    await p.translate(prompt, { id: 'claude-cli' });
    expect(readLog().args).not.toContain('--model');
    for (const bad of ['--dangerously-skip-permissions', 'a b', 'x;rm', '$(id)', '-m']) {
      await expect(p.translate(prompt, { id: 'claude-cli', model: bad })).rejects.toThrow(ProviderError);
    }
  });

  it('maps is_error results and nonzero exits to ProviderError (auth is fatal)', async () => {
    process.env.FAKE_KIND = 'claude';
    process.env.FAKE_MODE = 'claude-error';
    const p = new CliProvider(claudeSpec(bin, 10_000));
    await expect(p.translate(prompt, { id: 'claude-cli' })).rejects.toMatchObject({ fatal: true });
    process.env.FAKE_MODE = 'fail';
    process.env.FAKE_STDERR = 'segfault-ish sk-ant-api03-abcdefghijklmnop';
    const err = await p.translate(prompt, { id: 'claude-cli' }).then(() => new ProviderError('no error'), (e: ProviderError) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toContain('종료 코드 3');
    expect(err.message).not.toContain('abcdefghijklmnop'); // secrets redacted
    expect((err as ProviderError).fatal).toBe(false);
  });
});

describe('codex-cli', () => {
  it('uses `codex exec ... -` with stdin and reads the last-message file', async () => {
    process.env.FAKE_KIND = 'codex';
    const p = new CliProvider(codexSpec(bin, 10_000));
    const out = await p.translate(prompt, { id: 'codex-cli', model: 'gpt-5-codex' });
    expect(JSON.parse(out)['k.quote']).toBe('[KO] He said "hi" & left'); // file content, not stdout noise
    const { args, stdin } = readLog();
    expect(args.slice(0, 7)).toEqual(['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--color', 'never']);
    expect(args[7]).toBe('--output-last-message');
    expect(args[8]).toMatch(/last-message\.txt$/);
    expect(args.slice(9)).toEqual(['--model', 'gpt-5-codex', '-']);
    expect(stdin).toContain('[INPUT]');
  });
});

describe('gemini-cli', () => {
  it('uses -p + --output-format json, stdin carries the prompt, parses `response`', async () => {
    process.env.FAKE_KIND = 'gemini';
    const p = new CliProvider(geminiSpec(bin, 10_000));
    const out = await p.translate(prompt, { id: 'gemini-cli', model: 'flash' });
    expect(JSON.parse(out)['item.m.a']).toBe('[KO] Apple ⟦0⟧');
    const { args, stdin } = readLog();
    expect(args[0]).toBe('-p');
    expect(args.slice(2)).toEqual(['--output-format', 'json', '--model', 'flash']);
    expect(args[1]).not.toContain('Apple');
    expect(stdin).toContain('Apple');
  });
  it('surfaces JSON error objects', async () => {
    process.env.FAKE_KIND = 'gemini';
    process.env.FAKE_MODE = 'gemini-error';
    await expect(new CliProvider(geminiSpec(bin, 10_000)).translate(prompt, { id: 'gemini-cli' })).rejects.toThrow(/quota/);
  });
});

describe('timeout and cancellation kill the whole process tree', () => {
  it('timeout', async () => {
    process.env.FAKE_KIND = 'codex';
    process.env.FAKE_MODE = 'hang';
    const p = new CliProvider(codexSpec(bin, 1500));
    const err = await p.translate(prompt, { id: 'codex-cli' }).then(() => new Error('no error'), (e: Error) => e);
    expect(err.message).toContain('시간 초과');
    const pids = JSON.parse(fs.readFileSync(pidFile(), 'utf8'));
    await waitFor(() => !alive(pids.child) && !alive(pids.self));
  });

  it('AbortSignal', async () => {
    process.env.FAKE_KIND = 'gemini';
    process.env.FAKE_MODE = 'hang';
    const ac = new AbortController();
    const p = new CliProvider(geminiSpec(bin, 60_000));
    const pending = p.translate(prompt, { id: 'gemini-cli' }, ac.signal).then(() => new Error('no error'), (e: Error) => e);
    await waitFor(() => fs.existsSync(pidFile()));
    const pids = JSON.parse(fs.readFileSync(pidFile(), 'utf8'));
    expect(alive(pids.child)).toBe(true);
    ac.abort();
    const err = await pending;
    expect(err.name).toBe('AbortError');
    await waitFor(() => !alive(pids.child) && !alive(pids.self));
  });

  it('already-aborted signal never spawns', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(runProcess({ command: process.execPath, args: ['-e', ''], cwd: dir, timeoutMs: 1000, signal: ac.signal })).rejects.toBeInstanceOf(ProcessError);
  });
});

describe('runProcess', () => {
  it('reports ENOENT as spawn error and caps output', async () => {
    await expect(runProcess({ command: path.join(dir, 'missing-bin'), args: [], cwd: dir, timeoutMs: 2000 })).rejects.toMatchObject({ kind: 'spawn' });
    await expect(
      runProcess({ command: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(5000))'], cwd: dir, timeoutMs: 5000, maxOutputBytes: 1000 }),
    ).rejects.toMatchObject({ kind: 'output-limit' });
  });
  it('killTree is exported for reuse', () => expect(typeof killTree).toBe('function'));
});
