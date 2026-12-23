# @mct/server

Local Fastify server for MC Mod Translator v3. Binds to `127.0.0.1` only (default port 4317). API contract: `packages/shared/src/index.ts`.

```
npm run dev       # tsx watch
npm start         # serves API (+ apps/web/dist if built, with SPA fallback)
npm test          # vitest (no real CLI/API calls)
npm run typecheck
MCT_LIVE_CLI=1 npx vitest run tests/live-cli.test.ts   # real claude call (uses subscription)
```

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 4317 | listen port (127.0.0.1) |
| `MCT_DATA_DIR` | `~/.mc-translator` | `data.db` (SQLite) and `uploads/` (temporary jars; wiped on start) |
| `MCT_ENABLE_MOCK` | off | `1` exposes the `mock` provider (deterministic fake: `[KO] ` + source, tokens kept; source containing `FAILME` corrupts tokens -> `failed`) |
| `MCT_MOCK_DELAY_MS` | 0 | per-call delay of mock (to test progress/cancel) |
| `MCT_MAX_UPLOAD_MB` | 1024 | per-file upload limit |
| `MCT_CLI_TIMEOUT_MS` / `MCT_API_TIMEOUT_MS` | 180000 / 120000 | per call timeouts |
| `MCT_CLAUDE_BIN` `MCT_CODEX_BIN` `MCT_GEMINI_BIN` | PATH lookup | override CLI executable (also used by tests with fake CLIs) |
| `MCT_DEV_ORIGINS` | on | `0` disables allowing Vite `localhost:5173` as Host/Origin |
| `OPENAI_API_KEY` `ANTHROPIC_API_KEY` `OPENROUTER_API_KEY` `GEMINI_API_KEY` | - | picked up when the request has no `apiKey` |

API keys sent by the client live only in the in-memory job object; they are never written to disk or logs (error text is redacted).

## Structure

```
src/
  app.ts              routes, validation (zod), error handler, SSE, static + SPA fallback
  index.ts            entry (listen 127.0.0.1)
  config.ts security.ts
  providers/          engines: "prompt in -> text out" only
    cli.ts            claude / codex / gemini CLI via cross-spawn
    api.ts            anthropic (SDK), openai / openrouter / gemini / ollama (openai SDK, compat endpoints)
    mock.ts registry.ts types.ts
  quality/            engine-independent pipeline (PLAN 1.3)
    pipeline.ts       prefilter -> TM -> mask -> phase 1 names -> glossary -> phase 2 -> validate/retry -> review
    placeholders.ts validate.ts prompt.ts glossary.ts(vanilla terms) names.ts styleGuide.ts
  jar/                zip.ts (defensive reader), analyze.ts (mod info, lang/.lang/patchouli)
                      vanilla.ts (recognizes untouched vanilla strings by hash)
  modpack/            analyze.ts (pack layouts, merging), kubejs.ts, snbt.ts (FTB Quests), literals.ts (in-place replacement)
  mods/registry.ts    uploads on disk + parsed data in memory; a pack also registers the jars inside it
  jobs/manager.ts     Job state, SSE events, cancel, retranslate, entry edit, TM saving
  export/             packFormats.ts (version table), resourcePack.ts, overlay.ts (files for the modpack folder)
  db/store.ts         node:sqlite: TM, glossary, settings, mct-ark import/export
  util/               proc.ts (spawn, timeout, abort, process-tree kill), errors.ts
tests/                vitest
assets/vanilla_en_us.bin  4-byte hashes of vanilla English strings of 12 versions; rebuild with scripts/vanilla-hashes.mjs
assets/pack_icon.png  128x128 PNG (re-encoded from the legacy asset, which was a JPEG with a .png name)
```

## How each CLI is invoked

The prompt always goes through **stdin**; argv holds only fixed flags and an optional whitelisted model name (`^[A-Za-z0-9._:/][A-Za-z0-9._:/-]{0,127}$`). Each call runs in a fresh temp directory (cwd) which is removed afterwards. Timeout / abort kills the whole process tree (`taskkill /pid N /T /F` on Windows, process group SIGKILL elsewhere).

- **claude-cli** (flags verified with `claude --help`, v2.1.346; smoke tested live):
  `claude -p --output-format json --no-session-persistence --safe-mode --disable-slash-commands --system-prompt "<fixed text>" [--model M] --tools ""`
  stdin = system + user prompt. Output: JSON `{type:"result", is_error, result}`; `result` is the text. `--safe-mode` disables hooks/CLAUDE.md/plugins/MCP, `--tools ""` disables all tools. (`--bare` is deliberately not used: it would stop OAuth/subscription auth.)
- **codex-cli** (not installed here; per OpenAI docs, unverified locally):
  `codex exec --skip-git-repo-check --ephemeral --sandbox read-only --color never --output-last-message <tmpfile> [--model M] -`
  `-` = read prompt from stdin; the final message is read from the file (stdout is only a fallback).
- **gemini-cli** (not installed here; per Gemini CLI docs, unverified locally):
  `gemini -p "<fixed text>" --output-format json [--model M]`
  stdin is appended to the `-p` text in headless mode; output `{response, stats, error?}`. No documented flag disables tools; headless mode does not auto-approve tool calls.
- **detect()**: runs `<bin> --version` (PATH, then `~/.local/bin`, `%APPDATA%\npm`), cached 60 s. Not installed -> `available:false` + Korean install hint.

API engines: `anthropic` (SDK, `models.list()`; default `claude-sonnet-5-5`), `openai` / `openrouter` / `gemini` (openai SDK against OpenAI-compatible endpoints; `/models` for listing), `ollama` (`/api/tags` for listing, `/v1/chat/completions` for translation). Default concurrency: CLI 1, API 3.

## Quality pipeline notes

- Statuses: `skipped` (empty / placeholders-only), `existing` (missing-only), `memory` (TM hit, placeholder-compatible), `translated`, `flagged` (soft problem after retries, or reviewer remark), `failed` (hard problem after retries), `human`.
- Retry ladder: whole batch -> only the bad items in halves (retry 1) -> each bad item alone (retry 2); the error text is fed back in `<feedback>`. Engine errors (timeouts etc.) retry the same batch with backoff. Auth/missing-binary errors are fatal and fail the job.
- "Unchanged English" is a soft problem: after 2 retries it becomes `flagged` rather than `failed` (many mods legitimately keep names).
- Translated results are saved to the TM right after each batch (origin `ai`); `existing` translations are saved as origin `existing`; edits as `human`. TM merge: human > existing > ai, same rank newer wins.

- One request holds strings of one mod; leftovers of small mods share requests. Identical source strings of a job are translated once.
- Phase 2 also receives item/block names of the other mods in the job (exact case, lowest priority), because quests talk about them.

## Modpacks

Accepted: CurseForge zip (`manifest.json` + overrides), `.mrpack`, or any zip/folder with `mods`/`config`/`kubejs`/`resourcepacks` near its root.

- **Language files** anywhere below `assets/<ns>/lang/` (KubeJS assets, OpenLoader/Paxi, resource packs, also inside nested zips). First source wins: `kubejs/` > `openloader|paxi` > `resourcepacks/` > rest. Without an English file the other languages are not used as a source. Vanilla strings copied into the `minecraft` namespace are dropped.
- **Pack vs. mod jars** in one job: keys the pack redefines are taken from the pack only; the jar's Korean is reused when the pack kept the English text unchanged. Korean shipped by the pack wins over the jar's.
- **FTB Quests**: text properties in `quests/**/*.snbt` and `quests/lang/en_us*.snbt`. `{lang.keys}`, `{image:...}` and credit chapters are skipped.
- **KubeJS**: a tokenizer (scripts are never executed) finds known display calls. `create('id').displayName('X')` becomes a language key in the resource pack; tooltips, `tell`, `Text.*`/`Component.*` literals are replaced in a copy of the script. Concatenated strings are skipped.
- **External Patchouli books** (`patchouli_books/`): written to `<book>/ko_kr/`.
- `POST /api/export/overlay` returns everything a resource pack cannot carry, laid out relative to the instance folder. Only the characters of translated literals change.

## Export

`pack.mcmeta` uses `pack_format` for formats < 65 and `min_format`/`max_format` from 65 (25w31a / release 1.21.9). min_format is an integer when minor is 0, else `[major, minor]` (26.3 = 97.1 -> min [97,1]); max_format is the integer major (any minor). Confirmed on minecraft.wiki/w/Pack.mcmeta. Pack version table: `src/export/packFormats.ts` (source: minecraft.wiki Pack_format). Legacy packs get .lang chosen by the TARGET MC version: 1.11-1.12 -> ko_kr.lang, <=1.10 (pack format <=2) -> ko_KR.lang; 1.13+ always lowercase ko_kr.json. Manual pack_format <=3 is treated as legacy (<=2 uppercase). Existing mod translations are merged under the new ones. `includeFailed:true` writes the source text for failed keys.
