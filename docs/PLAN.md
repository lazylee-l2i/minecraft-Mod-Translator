# MC Mod Translator v3 — 기획서 (PM)

레거시: [v2.0](https://github.com/lazylee-l2i/minecraft-Mod-Translator/tree/fd77672) (Python/Tkinter, 참고용)
신규: 이 저장소

## 0. 목표

| # | 요구사항 | 출처 |
|---|---------|------|
| G1 | API 키 방식 + **구독형 AI CLI**(Claude Code `claude`, OpenAI `codex`, Google `gemini`)로 번역 가능 | 사용자 |
| G2 | 데스크톱 앱 → **웹 버전** 포팅 | 사용자, 레거시 README "웹서비스화" |
| G3 | **번역 품질 개선** | 사용자 |
| G4 | **프롬프트 개방**: 사용자가 번역 스타일/지시문을 편집 | 레거시 README "프롬프트 개방" |
| G5 | **번역 데이터 방주**: 번역 메모리(TM) 축적·재사용·내보내기/가져오기 | 레거시 README "방주" |

### 핵심 아키텍처 결정
- 구독형 CLI는 **사용자 PC에서** 실행되어야 하므로 "웹 버전" = **로컬 웹앱**입니다. `npm start`를 실행하면 Node 서버가 `127.0.0.1`에 뜨고, 브라우저 UI를 엽니다. 원격 호스팅은 범위 밖이지만 API 키 전용 모드라면 나중에 가능하도록 구조를 짭니다.
- 웹이 낯선 사용자를 위해 **Windows 프로그램**(`desktop`, Electron)도 제공합니다. 같은 서버와 화면을 그대로 담으며, 창·저장·종료 동작만 따로 구현합니다. 웹 사용자의 설치가 무거워지지 않도록 npm workspaces 밖에 둡니다.
- 언어는 TypeScript 하나로 통일합니다. 구성은 npm workspaces 모노레포입니다.
  - `packages/shared` — **팀 간 API 계약**(타입). PM 소유이며, 변경이 필요하면 PM에게 보고한 뒤 고칩니다.
  - `apps/server` — Fastify, `node:sqlite`(네이티브 빌드 없음), fflate(zip), cross-spawn(Windows .cmd 호환)
  - `apps/web` — React 19 + Vite + TanStack Query
- Node 22+ 필수 (현재 PC: v26.15.0)

## 1. 기능 명세

### 1.1 번역 엔진 (Backend) — G1
공통 인터페이스: `TranslationProvider { id, kind: 'api'|'cli', detect(), listModels(cfg), translate(prompt, cfg, signal) }`.
엔진은 "프롬프트 → 텍스트"만 책임지고, 품질 파이프라인(§1.3)은 엔진에 무관하게 공통입니다.

| id | kind | 비고 |
|----|------|------|
| `claude-cli` | cli | `claude -p --output-format json` 계열. **반드시 `claude --help`로 실제 플래그 확인.** 도구 사용 비활성화, 1턴, 임시 cwd(프로젝트 CLAUDE.md/훅 로딩 방지). 이 PC에 설치되어 있음 → 실제 스모크 테스트 필수(소량) |
| `codex-cli` | cli | `codex exec` (stdin 입력, 마지막 메시지 파일 출력). 미설치 → 공식 문서 기준 구현 + 모의 프로세스 테스트 |
| `gemini-cli` | cli | `gemini -p` / `--output-format json`. 미설치 → 동일 |
| `anthropic` | api | `@anthropic-ai/sdk` |
| `openai` | api | `openai` SDK |
| `openrouter` | api | OpenAI 호환 baseURL |
| `gemini` | api | OpenAI 호환 엔드포인트 |
| `ollama` | api | 로컬, `/api/tags`로 모델 목록 |

규칙:
- 프롬프트는 **stdin**으로 전달합니다(argv 길이 제한과 인젝션 방지). 타임아웃과 AbortSignal 취소를 지원하고, 취소 시 프로세스 트리를 종료합니다.
- `detect()`: PATH 탐색 + `--version`. 설치 안내 문구를 반환합니다.
- CLI의 기본 동시성은 1(구독 rate limit 고려), API는 기본 3이며 설정 가능합니다.
- API 키는 **서버 메모리에만** 둡니다(레거시 정책 유지). 환경변수(`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`)도 인식합니다. 디스크·로그에 남기지 않습니다.

### 1.2 모드 분석 (Backend)
- `.jar` 업로드(다중) → mod 정보(Fabric/Quilt/Forge/NeoForge, 레거시 `jar_extractor.py` 참고)
- 언어 파일: `assets/<ns>/lang/en_us.json` **및 1.12 이하 `en_US.lang`(key=value)**. 원본 언어가 en_us가 아닌 모드도 지원합니다(레거시 기능 유지: 가용 언어 중 소스 선택).
- 기존 `ko_kr` 감지 → 커버리지(%) 계산. 모드 `missing-only`이면 없는 키만 번역합니다(레거시는 "통째 생략"이었음 → 개선).
- (P1) Patchouli 가이드북 `assets/<ns>/patchouli_books/**/en_us/**/*.json`의 텍스트 필드

### 1.2.1 모드팩 (2026-12-23 추가)
- 입력: CurseForge zip, `.mrpack`, 인스턴스 폴더. 모드팩에 들어 있는 jar는 각각 모드로 등록합니다.
- 대상: 모드팩이 덮어쓰는 언어 파일, FTB Quests, KubeJS 스크립트, 외부 Patchouli 책. 바닐라에서 그대로 복사된 문장은 제외합니다.
- 리소스팩에 넣을 수 없는 파일은 "모드팩 파일" zip으로 따로 내보냅니다. 번역한 글자 외에는 원본을 바꾸지 않습니다.
- 범위 밖: CraftTweaker(`.zs`), 모드별 설정 파일의 글, `data/` 아래의 옛 Patchouli 책
- 처리 규칙의 자세한 내용은 `apps/server/README.md`의 Modpacks를 봅니다.

### 1.3 번역 품질 파이프라인 (Backend 핵심) — G3
레거시 문제점: 플레이스홀더 깨짐 검증 없음, 배치 실패 시 **원문을 조용히 섞어 넣음**, 용어 불일치(같은 아이템 이름이 파일마다 다르게 번역됨), 문맥 부족.

1. **사전 필터**: 빈 값, 플레이스홀더·숫자만 있는 값, 이미 ko_kr에 있는 값(missing-only)은 번역하지 않습니다(`skipped`/`existing`).
2. **번역 메모리 조회**(G5): `(source_lang, target_lang, source_text)` 정확 일치이면 재사용합니다(`memory`). 사람이 수정한 값(`human`)이 최우선입니다. 모드 버전 업데이트 시 바뀐 문자열만 번역됩니다.
3. **플레이스홀더 마스킹**: `%s %d %1$s %.2f %%`, `§[0-9a-fk-or]`, `{name}`/`{0}`, `<tag>`, `\n`, `$(...)`(Patchouli), `&[0-9a-f]`를 `⟦0⟧` 형태 토큰으로 치환합니다. 번역 후 토큰 집합이 **정확히 일치**하는지 검증한 뒤 복원합니다.
4. **2단계 번역(용어 일관성)**: 1단계에서 이름류 키(`item.*`, `block.*`, `entity.*`, `effect.*`, `enchantment.*`, `biome.*` 중 설명 접미사가 아닌 것)를 먼저 번역합니다. 그 결과를 **모드 용어집**으로 만들어 2단계(설명·툴팁·GUI·발전과제)의 프롬프트에 주입합니다.
5. **용어집**: (a) 내장 바닐라 마인크래프트 공식 한국어 용어 약 120개(직접 큐레이션한 짧은 목록. Mojang 언어 파일을 통째로 포함하는 것은 금지) (b) 사용자 용어집(UI 편집) (c) 2단계 모드 용어집. 배치 안에 등장하는 용어만 프롬프트에 넣습니다.
6. **문맥 제공**: 모드 이름, 키 이름(카테고리 힌트), 같은 접두사 키를 한 배치에 묶어 정렬(`item.x`와 `item.x.tooltip`이 함께 가도록)
7. **스타일 가이드**(기본 프리셋 + 사용자 편집 가능, G4): 마인크래프트 한국어 공식 표기 관례, 아이템명은 명사형, UI는 간결하게, 고유명사 처리 방침. **출력 형식·마스킹 규칙 같은 시스템 불변 지시문은 사용자가 편집할 수 없습니다.**
8. **응답 검증**: JSON 파싱(코드블록·잡설 제거), 키 누락·추가 여부, 토큰 일치, 빈 값, 한글 미포함(원문 그대로인 경우 — 고유명사일 수 있으므로 `flagged`로 표시)을 확인합니다. 실패 시 **배치를 절반으로 쪼개 재시도하고 → 개별 항목으로 재시도하며, 이때 오류 내용을 피드백**합니다(최대 2회). 최종 실패는 `failed`로 표시하고 리뷰 화면에 노출합니다. **원문을 조용히 섞지 않습니다.**
9. **(옵션) 검수 패스**: 번역 결과를 LLM이 다시 검토해 오역·불일치를 `flagged`와 사유로 표시합니다. 기본은 꺼짐입니다.
10. 배치 결과는 완료 즉시 TM에 저장합니다 → 중단 후 재실행하면 자연스럽게 이어서 진행됩니다.

### 1.4 번역 메모리 "방주" — G5
- SQLite `~/.mc-translator/data.db` (경로는 `MCT_DATA_DIR`로 변경 가능)
- 테이블: translation memory(소스 텍스트 기준 + 출처 mod_id/key/version, origin: `ai|human|existing`, provider/model, 시각), user glossary, settings
- 내보내기/가져오기: JSON(`mct-ark` 포맷 v1). 충돌 시 `human` > `existing` > `ai`, 같은 등급이면 최신 우선. 원격 공유 서버는 범위 밖입니다(포맷이 향후 공유의 기반).

### 1.5 출력
- 리소스팩 zip: `pack.mcmeta` + `assets/<ns>/lang/ko_kr.json`(1.11~1.12는 `ko_kr.lang`, 1.10 이하는 `ko_KR.lang` — 대상 MC 버전 기준) + `pack.png`(레거시 `assets/pack_icon.png` 재사용)
- 대상 MC 버전 → pack_format 매핑(레거시 표 이관). **1.21.9+의 pack.mcmeta 포맷 변경(min_format/max_format)과 2026년 이후 버전 체계(예: 26.x)를 minecraft.wiki에서 확인하여 반영**합니다. 확인이 불가하면 "직접 입력" 옵션을 둡니다.
- 기존 ko_kr이 있는 모드는 기존 번역과 신규 번역을 병합해 출력합니다.

### 1.6 Web UI (Frontend)
한 화면 흐름(단계형 워크플로) — **taste-skill(`.agents/skills/design-taste-frontend/SKILL.md`)의 dashboard 지침을 따릅니다.** UI 문구는 **한국어**입니다.
1. **엔진**: 감지된 CLI는 상태(설치됨/미설치 + 설치 방법)와 함께 표시합니다. API 엔진은 키 입력과 모델 목록 불러오기를 지원하고, "연결 테스트" 버튼을 둡니다. 구독형 CLI가 감지되면 추천합니다.
2. **모드**: 드래그앤드롭 업로드, 모드별 이름/버전/로더/언어 파일 수/기존 한글 커버리지, 제거
3. **옵션**: MC 버전, missing-only/전체, TM 사용, 2단계 번역, 검수 패스, 배치 크기, 동시성
4. **진행**: SSE 실시간 진행률(모드별·전체), 단계(1단계/2단계), 로그, 취소
5. **리뷰**: 원문/번역 표, 상태 필터(failed/flagged 우선), 플레이스홀더 하이라이트, 인라인 수정(→ TM `human` 저장), 선택 항목 재번역, 검색
6. **내보내기**: 리소스팩 다운로드
- **설정**: 스타일 가이드 편집(기본값 복원), 사용자 용어집 CRUD, 방주(TM) 통계/내보내기/가져오기
- 접근성: 키보드 조작, 포커스, 대비, `prefers-reduced-motion`. 1280px 데스크톱 기준이며 모바일에서도 깨지지 않아야 합니다.

### 1.7 보안 (로컬 서버가 프로세스를 실행하므로 필수)
- `127.0.0.1`에만 바인드합니다.
- `Host` 헤더 검사(DNS rebinding 방지)와 상태 변경 요청의 `Origin` 검사를 합니다. 허용 출처는 자기 자신과 dev 서버뿐입니다.
- 업로드 크기 제한, zip 엔트리 경로 검증(zip slip), zip bomb 방지(압축 해제 크기 상한)
- CLI 인자에 사용자 입력을 넣지 않습니다(모델명은 허용 문자 화이트리스트 `[A-Za-z0-9._:/-]`).

## 2. 실행/개발 명령 (루트)
- `npm run dev` — server(4317) + web(5173, `/api` 프록시) 동시 실행
- `npm run build` / `npm start` — web 빌드 후 server가 정적 서빙(4317)
- `npm test` — 전 워크스페이스 vitest
- `npm run typecheck`

## 3. 작업 분배 및 수용 기준

### Backend 팀 (`apps/server`)
- B1 Provider 8종 + detect/listModels/test. **수용**: claude-cli 실제 스모크(짧은 3개 항목 번역 성공), 나머지 CLI는 가짜 실행 파일로 인자·stdin·파싱·타임아웃·취소 테스트
- B2 jar/lang 분석(json, .lang, 기존 ko_kr 커버리지). **수용**: 테스트용 jar를 코드로 생성해 Fabric/Forge/NeoForge/1.12 .lang 케이스 통과
- B3 품질 파이프라인 §1.3 전체. **수용**: 마스킹 왕복, 토큰 손상 시 재시도→failed, 배치 분할 재시도, 2단계 용어 주입, missing-only를 단위 테스트(가짜 provider)로 검증
- B4 TM/용어집/설정 SQLite + 방주 import/export. **수용**: 우선순위 병합 규칙 테스트
- B5 Job 실행기 + SSE + 취소 + 재번역 + 엔트리 수정. B6 리소스팩 export. B7 보안 §1.7
- `packages/shared` 타입을 그대로 구현합니다(응답 형태 일치).

### Frontend 팀 (`apps/web`)
- F1~F6 §1.6 화면 전체 + 설정. `packages/shared` 타입만 사용합니다. 백엔드가 없을 때는 MSW 없이 간단한 mock 모드로 개발해도 되지만, **최종은 실제 서버와 연동**합니다.
- **수용**: vitest + Testing Library로 핵심 상호작용(엔진 선택, 업로드 목록, 리뷰 수정) 검증, `npm run build` 성공, 콘솔 에러 0

### QA 팀
- 실제 서버와 웹을 띄워 Playwright로 E2E를 수행합니다. 업로드 → 번역(가짜 provider `mock`, `MCT_ENABLE_MOCK=1`일 때만 노출) → 리뷰 수정 → 내보내기 zip 내용 검증
- claude-cli 실번역 소량 1회
- 보안 체크(외부 Origin POST 거부, Host 위조 거부, zip slip jar)
- 각 수용 기준에 대해 pass/fail과 증거를 제출합니다.

## 4. 범위 밖
원격 호스팅/계정, 공용 방주 서버, 모드 jar 자체 수정, 한국어 외 대상 언어 UI(내부 타입은 target_lang 문자열로 일반화만 해둠)
