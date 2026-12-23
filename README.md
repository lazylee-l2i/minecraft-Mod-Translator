# Minecraft Mod Translator v3

마인크래프트 모드(`.jar`)를 AI로 한국어로 번역해 **리소스팩**으로 만들어 주는 프로그램입니다. **Windows 프로그램**으로 설치해 쓰거나, **웹 버전**을 내 PC에서 켜고 브라우저로 쓸 수 있습니다. 모드 파일은 수정하지 않습니다.

![번역 결과를 검토하는 화면](docs/images/05-review.png)

- **구독 중인 AI로 번역**: Claude Code가 설치되어 있으면 API 키 없이 구독으로 번역합니다. Codex CLI, Gemini CLI와 API 키, Ollama도 지원합니다.
- **서식 기호 보호**: `%s`, `§a`, `{0}`, `<b>` 같은 기호가 번역 후에도 그대로 남았는지 검사합니다.
- **용어 통일**: 아이템과 블록 이름을 먼저 번역하고, 설명문에서도 같은 이름을 씁니다.
- **빠진 부분만 번역**: 모드에 한국어가 일부 들어 있으면 없는 문장만 채웁니다.
- **번역 재사용**: 한 번 번역한 문장은 "방주"에 저장되어, 모드가 업데이트되어도 바뀐 문장만 새로 번역합니다.

## 목차
1. [설치와 실행](#설치와-실행)
2. [AI 준비하기](#ai-준비하기)
3. [사용 방법](#사용-방법)
4. [게임에 적용하기](#게임에-적용하기)
5. [번역을 내 취향에 맞추기](#번역을-내-취향에-맞추기)
6. [문제가 생겼을 때](#문제가-생겼을-때)
7. [데이터와 보안](#데이터와-보안)
8. [알려진 한계](#알려진-한계)
9. [개발자용 정보](#개발자용-정보)

## 설치와 실행

두 버전은 화면과 번역 기능이 같습니다. 방주와 용어집도 함께 쓰므로 나중에 바꿔 써도 됩니다.

| | Windows 프로그램 | 웹 버전 |
|---|---|---|
| 추천 대상 | 처음 쓰는 분, 터미널이 낯선 분 | 개발자, macOS·Linux 사용자 |
| 준비물 | 없음 (Windows 10 이상, 64비트) | Node.js 22 이상 |
| 실행 | 아이콘 더블클릭 | 터미널에서 `npm start` 후 브라우저로 접속 |

### Windows 프로그램

![Windows 프로그램 화면](docs/images/desktop-app.png)

[다운로드 페이지](https://github.com/lazylee-l2i/minecraft-Mod-Translator/releases/latest)에서 하나를 받아 실행합니다.

- **`MC-Mod-Translator-Setup-3.0.0.exe`** (추천): 설치하면 바탕 화면에 아이콘이 생깁니다.
- **`MC-Mod-Translator-Portable-3.0.0.exe`**: 설치 없이 바로 실행합니다. 켤 때마다 10초쯤 더 걸립니다.

> 처음 실행할 때 **"Windows의 PC 보호"** 화면이 나올 수 있습니다. 개인이 만든 프로그램이라 유료 인증서로 서명하지 않았기 때문입니다. 이 저장소에서 받은 파일이 맞다면 **추가 정보 → 실행**을 누르세요.

프로그램에서만 되는 것:
- 리소스팩을 저장할 때 게임의 `resourcepacks` 폴더를 자동으로 찾아 엽니다.
- 번역 중에 창을 닫으면 정말 끌지 먼저 물어봅니다.

### 웹 버전

[Node.js](https://nodejs.org/) 22 이상을 설치한 뒤 실행합니다.

```bash
git clone https://github.com/lazylee-l2i/minecraft-Mod-Translator.git
cd minecraft-Mod-Translator
npm install
npm run build
npm start
```

브라우저에서 **http://127.0.0.1:4317** 을 엽니다. 끌 때는 터미널에서 `Ctrl+C`를 누릅니다. 다음부터는 `npm start`만 실행하면 됩니다.

## AI 준비하기

아래 중 **하나만** 준비하면 됩니다.

### 구독형 도구

| 도구 | 설치 | 로그인 |
|---|---|---|
| Claude Code | [설치 안내](https://claude.com/claude-code) | 터미널에서 `claude` 실행 |
| Codex CLI | `npm i -g @openai/codex` | 터미널에서 `codex` 실행 |
| Gemini CLI | `npm i -g @google/gemini-cli` | 터미널에서 `gemini` 실행 |

API 요금 대신 구독 사용량을 씁니다. 번역량이 많으면 사용 한도에 빨리 닿을 수 있습니다.

> 실제 번역까지 확인한 도구는 Claude Code입니다. Codex CLI와 Gemini CLI는 공식 문서대로 구현했지만 실제 프로그램으로는 아직 확인하지 못했습니다.

### API 키

Anthropic, OpenAI, OpenRouter, Google Gemini의 API 키를 화면에 입력합니다. 쓴 만큼 요금이 나옵니다.

### Ollama

[Ollama](https://ollama.com/)를 설치하고 모델을 내려받으면 내 PC에서 무료로 번역합니다. 품질과 속도는 모델과 그래픽카드에 따라 다릅니다.

## 사용 방법

### 1. AI 고르기
설치된 도구에는 "설치됨"이 표시됩니다. **연결 테스트**로 동작을 확인할 수 있습니다. 도구를 방금 설치했다면 **설치 상태 다시 확인**을 누르세요.

![AI를 고르는 화면](docs/images/01-engine.png)

### 2. 모드 올리기
`.jar` 파일을 끌어다 놓습니다. 여러 개를 한꺼번에 올릴 수 있고, 문장 수와 이미 들어 있는 한국어 비율을 보여 줍니다.

![모드를 올리는 화면](docs/images/02-mods.png)

### 3. 번역 방식 정하기
처음이라면 기본값 그대로 **번역 시작**을 누르면 됩니다.

![번역 방식을 정하는 화면](docs/images/03-options.png)

### 4. 기다리기
이름을 먼저, 설명문을 나중에 번역합니다. 도중에 취소해도 그때까지 번역한 문장은 방주에 남아서, 다시 시작하면 이어서 진행됩니다.

![번역이 진행되는 화면](docs/images/04-progress.png)

### 5. 결과 고치기
번역에 실패했거나 확인이 필요한 문장이 먼저 나옵니다. 번역문을 누르면 바로 고칠 수 있고, 직접 고친 번역은 다음번에 가장 먼저 쓰입니다. 골라서 다시 번역할 수도 있습니다.

![번역문을 직접 고치는 화면](docs/images/05-review-edit.png)

### 6. 내보내기
게임 버전을 고르고 **리소스팩 다운로드**를 누릅니다. 목록에 없는 버전은 팩 형식 번호(pack_format)를 직접 입력합니다.

![리소스팩을 내보내는 화면](docs/images/06-export.png)

## 게임에 적용하기

Windows 프로그램에서 `resourcepacks` 폴더에 바로 저장했다면 2번부터 하면 됩니다.

1. 내려받은 `.zip`을 압축을 풀지 말고 `resourcepacks` 폴더에 넣습니다.
   - Windows: `%appdata%\.minecraft\resourcepacks`
   - macOS: `~/Library/Application Support/minecraft/resourcepacks`
   - Linux: `~/.minecraft/resourcepacks`
2. 게임에서 **설정 → 리소스 팩**을 열고 팩을 켭니다.
3. 게임 언어를 **한국어**로 설정합니다.

CurseForge나 Modrinth 같은 실행기를 쓴다면 해당 모드팩 폴더 안의 `resourcepacks`에 넣으세요.

## 번역을 내 취향에 맞추기

왼쪽 아래 **설정**에서 바꿉니다. 바꾼 내용은 다음 번역부터 적용됩니다.

**번역 스타일**: AI에게 주는 말투와 표기 규칙을 직접 고칩니다.

![번역 스타일 편집 화면](docs/images/07-settings-style.png)

**용어집**: 특정 단어의 번역을 정해 둡니다. 기본 제공 용어보다 우선합니다.

![용어집 화면](docs/images/08-settings-glossary.png)

**방주(번역 기록)**: 쌓인 번역을 파일로 내보내거나 가져옵니다. 친구와 번역을 나눌 때 쓸 수 있습니다.

## 문제가 생겼을 때

| 증상 | 해결 |
|---|---|
| 도구가 "설치 안 됨"으로 나옴 | 새 터미널에서 `claude --version`처럼 실행되는지 확인하고, 번역기를 껐다 켠 뒤 **설치 상태 다시 확인**을 누릅니다. |
| 연결 테스트 실패 | 터미널에서 도구를 직접 실행해 로그인되어 있는지 확인합니다. API 키를 쓴다면 키와 남은 크레딧을 확인합니다. |
| 번역이 중간에 멈추거나 실패가 많음 | 구독 한도에 닿았는지 확인합니다. 옵션의 **고급 설정**에서 배치 크기를 줄여 보세요. 로컬 모델에서 특히 효과가 있습니다. |
| "Windows의 PC 보호" 화면이 나옴 | **추가 정보 → 실행**을 누릅니다. [이유](#windows-프로그램) |
| 웹 버전에서 `4317` 포트를 이미 쓰고 있음 | 다른 포트로 실행합니다. PowerShell: `$env:PORT=4400; npm start` / macOS·Linux: `PORT=4400 npm start` |
| 게임에서 영어로 나옴 | 게임 언어가 한국어인지, 리소스팩이 켜져 있는지, 내보낼 때 고른 버전이 맞는지 확인합니다. 언어 파일을 쓰지 않고 코드에 직접 적힌 글자는 번역할 수 없습니다. |

## 데이터와 보안

- 방주, 용어집, 설정은 내 PC의 `~/.mc-translator/data.db`에 저장됩니다. 위치는 환경변수 `MCT_DATA_DIR`에 전체 경로를 넣어 바꿉니다.
- API 키는 디스크에 저장하지 않습니다. 새로고침하면 다시 입력해야 합니다. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` 환경변수로도 넣을 수 있습니다.
- 모드 파일은 내 PC에서 처리합니다. 번역할 문장은 고른 AI 서비스로 전송됩니다(Ollama 제외).
- 번역기는 내 PC에서만 접속할 수 있습니다. 웹 버전에는 로그인 기능이 없으니 인터넷에 공개하지 마세요.

## 알려진 한계

- **JS 기반 스크립트(KubeJS 등)가 들어간 모드팩**은 아직 테스트를 마치지 못했습니다. 현재 테스트를 진행하고 있으며, 그 전까지는 일부 문장이 번역되지 않거나 예상과 다르게 동작할 수 있습니다.
- 실행 프로그램은 Windows용만 있고, Windows 11에서 확인했습니다. 자동 업데이트는 없으니 새 버전은 다시 받아 설치하세요.
- 만든 리소스팩의 형식은 검사했지만, 실제 게임에 넣어 보는 테스트는 아직 하지 못했습니다.
- Codex CLI, Gemini CLI와 Anthropic, OpenRouter, Gemini API는 실제 서비스로 확인하지 못했습니다.
- 26.x 버전의 팩 형식 번호는 [Minecraft Wiki](https://minecraft.wiki/w/Pack_format)의 표를 따랐습니다.
- 기본 용어 120개는 사람의 검수를 거치지 않았습니다. 틀린 용어를 발견하면 이슈로 알려 주세요.
- 번역기를 끄면 진행 중이던 작업 목록은 사라집니다. 방주에 저장된 번역은 남습니다.

## 개발자용 정보

```
packages/shared   화면과 서버가 함께 쓰는 API 타입
apps/server       Fastify 서버: AI 연결, 번역 품질 처리, jar 분석, 방주(SQLite), 리소스팩 생성
apps/web          React + Vite 화면
desktop           Windows 프로그램(Electron). 위의 서버와 화면을 그대로 담아 창으로 보여 줌
docs              기획서, QA 보고서, 화면 캡처
```

```bash
npm run dev         # 서버 4317 + 화면 http://localhost:5173
npm test
npm run typecheck
```

Windows 실행 파일 만들기 (결과는 `desktop/release`):

```bash
npm install && npm run build
npm --prefix desktop install
npm --prefix desktop run dist
```

- [서버 문서](apps/server/README.md): 환경변수, CLI 호출 방식
- [기획서](docs/PLAN.md)
- [QA 보고서](docs/QA_REPORT.md)

Python으로 만든 이전 버전(v2)은 [여기](https://github.com/lazylee-l2i/minecraft-Mod-Translator/tree/fd77672)에서 볼 수 있습니다.

## 라이선스

[MIT](LICENSE). 버그 제보와 기능 제안은 이슈로 남겨 주세요.

Mojang 또는 Microsoft와 관련 없는 비공식 프로그램입니다.
