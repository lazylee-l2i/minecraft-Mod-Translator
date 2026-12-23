import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export interface AppConfig {
  port: number;
  dataDir: string;
  /** temporary jars, wiped on start; default <dataDir>/uploads */
  uploadsDir?: string;
  enableMock: boolean;
  maxUploadBytes: number;
  cliTimeoutMs: number;
  apiTimeoutMs: number;
  bins: { claude?: string; codex?: string; gemini?: string };
  /** allow http://localhost:5173 (Vite dev server) as Origin/Host */
  devOrigins: boolean;
  webDist?: string;
  version: string;
}

function intEnv(v: string | undefined, def: number, min: number, max: number): number {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`잘못된 환경변수 값: ${v} (허용 범위 ${min}..${max})`);
  }
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<AppConfig> = {}): AppConfig {
  const webDist = path.resolve(import.meta.dirname, '../../web/dist');
  const cfg: AppConfig = {
    port: intEnv(env.PORT, 4317, 0, 65535),
    dataDir: env.MCT_DATA_DIR ? path.resolve(env.MCT_DATA_DIR) : path.join(os.homedir(), '.mc-translator'),
    enableMock: env.MCT_ENABLE_MOCK === '1',
    maxUploadBytes: intEnv(env.MCT_MAX_UPLOAD_MB, 1024, 1, 2047) * 1024 * 1024,
    cliTimeoutMs: intEnv(env.MCT_CLI_TIMEOUT_MS, 180_000, 1000, 3_600_000),
    apiTimeoutMs: intEnv(env.MCT_API_TIMEOUT_MS, 120_000, 1000, 3_600_000),
    bins: {
      claude: env.MCT_CLAUDE_BIN || undefined,
      codex: env.MCT_CODEX_BIN || undefined,
      gemini: env.MCT_GEMINI_BIN || undefined,
    },
    devOrigins: env.MCT_DEV_ORIGINS !== '0',
    webDist: fs.existsSync(path.join(webDist, 'index.html')) ? webDist : undefined,
    version: '3.0.0',
    ...overrides,
  };
  return cfg;
}
