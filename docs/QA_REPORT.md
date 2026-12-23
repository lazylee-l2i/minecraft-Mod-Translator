# QA 최종 보고 (2026-12-20, 모드팩 시험 추가 2026-12-23)

> QA 스크립트와 테스트용 jar(악성 jar 포함)는 저장소에 올리지 않았습니다.

## 실행 요약
- 빌드/정적 검사: typecheck 통과, 서버 테스트 125개 통과(1개 skip: `MCT_LIVE_CLI=1`에서만 도는 실제 CLI 테스트), 웹 테스트 29개 통과, build 성공
- E2E(mock 엔진, 브라우저): 업로드 → 진행(SSE) → 취소/새로고침 복원 → 리뷰(수정·재번역·필터 재번역) → 내보내기 → 방주 왕복 모두 PASS.
- 보안: 127.0.0.1 바인드, 위조 Host/외부 Origin 거부, zip slip/압축 폭탄/과대 업로드 거부, 모델명 인젝션 거부, API 키가 디스크에 남지 않음. 모두 PASS.
- pack.mcmeta: 1.10.2(2, `ko_KR.lang`), 1.12.2(3, `ko_kr.lang`), 1.20.1(15), 1.21.4(46), 1.21.9(min/max_format 69), 26.3(min_format [97,1]). minecraft.wiki와 대조 완료.

## 결함과 처리
| ID | 심각도 | 내용 | 처리 |
|---|---|---|---|
| D1 | 높음 | 390px에서 가로 넘침(문서 폭 592px) | 수정. 모든 화면 scrollWidth=390 확인(mock 15개 상태 + 실서버 3개 화면) |
| D2 | 중간 | 재번역 완료 후 내보내기 화면에 오래된 running 상태가 남음 | 수정. 회귀 테스트 추가 |
| D3 | 중간 | 1.12 `.lang` 파일명 대소문자가 섞임 | 수정. 대상 MC 버전 기준(1.11+ 소문자) |
| D4 | 낮음 | 압축 해제 선언 크기 상한(4GB)이 관대함 | 수용(큰 엔트리를 읽지 않아 실질 위험 없음) |
| D5 | 낮음 | 업로드 거부가 200 + `rejected[]` | 수용(계약대로) |
| D6 | 낮음 | 필터 안 검색 0건 안내 없음 / 기본 용어 120개 / 실패 행까지 Tab 22회 | 검색 안내는 수정, 나머지는 수용 |

## Claude Code CLI 실번역 (구독)
조건: `claude-cli`(기본 모델), 가상 모드 "Arcane Forge"(Fabric), 48문장, twoPhase 켬, mode=all, 방주 미사용, 배치 40, 동시성 1.
결과: 24초. 1단계에서 이름 18개, 2단계에서 본문 30개를 번역했습니다. 검증 실패 3개가 분할 재시도로 복구되어 최종은 **translated 48 / failed 0 / flagged 0**입니다. 플레이스홀더는 전부 보존되었습니다.

| 원문 | 번역 | 평가 |
|---|---|---|
| Mana Crystal | 마나 수정 | 적절 |
| Craft a Mana Crystal using Redstone and Lapis Lazuli. | 레드스톤과 청금석으로 마나 수정을 제작하세요. | 바닐라 용어 준수, 이름 일관 |
| Look through the Ender Lens to see Ender Pearl trails and hidden Redstone wiring. | 엔더 렌즈로 들여다보면 엔더 진주의 궤적과 숨겨진 레드스톤 회로를 볼 수 있습니다. | 정확, 자연스러움 |
| Rune Crafting Table | 룬 제작대 | 바닐라 "제작대" 일치 |
| Repair tools using Mana Crystal instead of experience. | 경험치 대신 마나 수정을 사용해 도구를 수리합니다. | 1단계 이름 재사용 |
| Deals %1$s extra damage to Nether mobs. Requires a Rune Golem core to craft. | 네더 몹에게 %1$s의 추가 피해를 줍니다. 제작하려면 룬 골렘 코어가 필요합니다. | `%1$s` 보존 |
| A Redstone Core powers the Arcane Anvil and the Mana Conduit.\nHold <b>Shift</b> for details. | 레드스톤 코어는 비전 모루와 마나 전달체에 동력을 공급합니다.\n자세한 내용을 보려면 <b>Shift</b> 키를 누르고 있으세요. | `\n`, `<b>` 보존 |
| §cNot enough mana! You need %s more. | §c마나가 부족합니다! %s만큼 더 필요합니다. | 서식 보존 |
| Throw to teleport, like an Ender Pearl, but costs {0} mana. | 엔더 진주처럼 던져서 순간이동하지만, 마나를 {0}만큼 소모합니다. | `{0}` 보존 |
| Welcome, apprentice. Gather §6Mana Crystal§r from the Crystal Caverns and bring it to the Arcane Anvil.\n\nBeware of the Ember Wisp! | 어서 오세요, 견습생. 수정 동굴에서 §6마나 수정§r을 모아 비전 모루로 가져오세요.\n\n불씨 위습을 조심하세요! | 이름 4종 일관 |

아쉬운 점: "Arcane Forge"는 "아케인 포지"(음차), "Arcane Anvil"은 "비전 모루"(의역)로 엇갈렸습니다. 기본 스타일 가이드에 일관성 규칙을 추가한 뒤 같은 모드를 다시 번역했을 때(1회)는 "비전 대장간", "비전 모루"로 통일되었습니다.

## Windows 프로그램 (2026-12-23, Windows 11)
- 창 동작: 중복 실행 방지, 번역 중 닫기 확인, 외부 주소로 화면 이동 차단, `resourcepacks` 기본 저장 위치, 저장된 zip 내용, 종료까지 PASS(mock 엔진)
- 설치 파일: 설치 → 실행(1.5초) → Claude Code 연결 테스트 → jar 분석 → 종료 → 제거(바로가기·등록 정보 남지 않음) PASS
- 모드팩: 설치 파일과 휴대용 파일 모두에서 Homestead 모드팩 분석 PASS. 모드팩 파일의 저장 창과 안내 문구 PASS
- 휴대용 파일: 실행(약 11초) → jar 분석 → 종료 PASS
- 기본 포트를 다른 프로그램이 쓰고 있어도 다른 포트로 실행됨
- 확인하지 못한 것: Windows 10, 다른 PC에서의 SmartScreen·백신 반응

## 모드팩과 KubeJS (2026-12-23)

마인크래프트 1.20.1용 모드팩 2개로 시험했습니다. 모드팩 파일에 이름만 적힌 모드는 Modrinth에서 찾을 수 있는 것만 받아 `mods` 폴더로 올렸습니다.

| | DeceasedCraft 5.11.22 (Forge) | Homestead 2.0.2 (Fabric) |
|---|---|---|
| 함께 올린 모드 | 278개 (목록 433개 중) | 370개 |
| 전체 문장 | 44,300 | 58,179 |
| 한국어가 없는 문장 | 18,291 | 39,324 |
| AI 요청 수 (배치 40) | 416회 | 903회 |
| 파일 분석 | 약 9초 | 약 9초 |
| 가짜 엔진으로 전체 처리 | 약 4초 | 약 6초 |

- 가짜 엔진으로 업로드 → 번역 → 검토 → 내보내기 전체를 브라우저에서 실행: 두 모드팩 모두 PASS, 콘솔 오류 0개
- 리소스팩의 JSON 전부 해석됨. 모드팩 파일의 스크립트는 `node --check`, 퀘스트는 SNBT 해석 통과. 원본과 줄 단위로 비교해 번역한 줄만 바뀐 것을 확인
- 설치된 폴더 형태(파일 912개, 한글 폴더 이름)를 폴더 고르기로 올림: PASS. `saves` 폴더의 파일은 읽지 않음

### 독립 검수에서 나온 결함 (모두 수정, 회귀 테스트 추가)
| ID | 심각도 | 내용 |
|---|---|---|
| M1 | 높음 | KubeJS 툴팁에서 `.color('red')`의 색 이름, 명령어, 비교에 쓰는 문자열까지 번역함 |
| M2 | 높음 | 모드팩 2개를 함께 번역하면 경로가 같은 파일 하나가 사라짐. 모드팩별 폴더로 나눔 |
| M3 | 중간 | 고른 폴더의 이름이 `Downloads`, `versions` 등이면 모드를 찾지 못함 |
| M4 | 중간 | 매우 긴 스크립트에서 서버가 멈춤. 3만 줄을 5초 안에 처리 |
| M5 | 중간 | 모드팩 안의 zip을 푼 메모리가 해제되지 않음 |
| M6 | 낮음 | Windows 줄바꿈이 낀 문자열이 깨짐, 경로에 `\`를 쓰는 zip을 거부함 |

### 실제 번역 표본
Claude Code(기본 모델), 동시 요청 2개. 두 모드팩에서 퀘스트 한 장, 안내서, KubeJS 스크립트, 보상 상자 이름을 골라 147문장을 번역했습니다. 51초가 걸렸고 **translated 147 / failed 0 / flagged 0**입니다.

| 원문 | 번역 | 위치 |
|---|---|---|
| Craft an Enchanting Table and 15 Bookshelves | 마법 부여대 1개와 책장 15개를 제작하세요 | 퀘스트 |
| `&oObsidian Ingots are made by smelting Obsidian in a Blast Furnace.&r` | `&o흑요석 주괴는 용광로에서 흑요석을 제련하여 만듭니다.&r` | 퀘스트 |
| `Apocalypse Mode is currently: ${currentState}` | `현재 종말 모드 상태: ${currentState}` | KubeJS 메시지 |
| 1GB Ram Stick | 1GB 램 | KubeJS 아이템 이름 |

아쉬운 점: 모드팩 이름이 퀘스트에서는 "홈스테드", 안내서에서는 "Homestead"로 엇갈렸습니다. 이런 이름은 용어집에 넣으면 통일됩니다.

## 검증하지 못한 것
- codex/gemini CLI 실기 테스트(미설치. 가짜 실행 파일로만 검증)
- 실제 마인크래프트에 리소스팩을 적용한 테스트
- 대형 모드팩 전체를 실제 AI로 번역했을 때의 시간과 구독 한도 (표본만 번역)
- 1.20.1이 아닌 버전의 모드팩, 1.21 이후 FTB Quests 언어 파일 (만든 예제로만 확인)
- anthropic/openrouter/gemini API 실제 호출(가짜 HTTP 서버로 OpenAI 호환 경로만 검증)
