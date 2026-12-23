// Live E2E against a real server (MCT_ENABLE_MOCK=1) through the vite proxy. Usage: node scripts/live.mjs [baseUrl]
import { chromium } from '@playwright/test';
import { zipSync, strToU8, unzipSync } from 'fflate';
import { mkdirSync, readFileSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:5173';
const outDir = new URL('../screenshots/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
mkdirSync(outDir, { recursive: true });

const en = {};
for (let i = 0; i < 70; i++) {
  const k = i % 3 === 0 ? `item.livemod.thing_${i}` : `livemod.tooltip.line_${i}`;
  en[k] = i % 3 === 0 ? `Ruby Blade ${i}` : [`Right-click to open the %s menu (${i}).`, `§aRestores §c{0}§a hearts over %d seconds (${i}).`, `Press <b>Shift</b> for details (${i}).`][i % 3];
}
en['livemod.tooltip.failme_1'] = 'FAILME one %s';
en['livemod.tooltip.failme_2'] = 'FAILME two §a';
en['livemod.tooltip.failme_3'] = 'FAILME three {0}';
const ko = { 'item.livemod.thing_0': '루비 검 0', 'item.livemod.thing_3': '루비 검 3', 'item.livemod.thing_6': '루비 검 6' };
const jar = Buffer.from(zipSync({
  'fabric.mod.json': strToU8(JSON.stringify({ schemaVersion: 1, id: 'livemod', version: '2.4.0', name: 'Live Mod', depends: { fabricloader: '*' } })),
  'assets/livemod/lang/en_us.json': strToU8(JSON.stringify(en)),
  'assets/livemod/lang/ko_kr.json': strToU8(JSON.stringify(ko)),
}));

const errors = [];
const apiLog = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ko-KR', acceptDownloads: true });
const page = await ctx.newPage();
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push('pageerror ' + e.message));
page.on('response', (r) => r.url().includes('/api/') && !r.url().includes('/events') && apiLog.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`));
const shot = (id, full = false) => page.screenshot({ path: `${outDir}live-${id}.png`, fullPage: full });
const step = (m) => console.log('•', m);

await page.goto(`${base}/#/engine`);
await page.getByText('구독형 도구').waitFor();
await shot('1-engine', true);
await page.getByRole('radio', { name: /Mock/ }).check();
await page.getByRole('button', { name: '연결 테스트' }).click();
await page.getByText(/연결됐어요|연결에 실패/).waitFor();
step('engine test: ' + (await page.locator('.notice').first().innerText()).replace(/\n/g, ' '));
await shot('1-engine-mock-test', true);
await page.getByRole('button', { name: /다음: 모드 올리기/ }).click();

await page.getByText(/아직 올린 모드가 없어요|모드 \d+개/).waitFor();
await page.setInputFiles('#mod-files', [
  { name: 'live-mod.jar', mimeType: 'application/java-archive', buffer: jar },
  { name: 'not-a-mod.jar', mimeType: 'application/java-archive', buffer: Buffer.from('garbage') },
]);
await page.getByRole('heading', { name: /Live Mod/ }).waitFor();
step('mod list: ' + (await page.locator('.mod-row').first().innerText()).replace(/\n/g, ' | '));
await shot('2-mods', true);
await page.getByRole('button', { name: /다음: 옵션 정하기/ }).click();

await page.getByRole('heading', { name: '번역 방식을 정하세요' }).waitFor();
await shot('3-options', true);
await page.getByRole('button', { name: '번역 시작' }).click();
await page.getByRole('heading', { name: /번역하는 중이에요|번역이 끝났어요/ }).waitFor();
await shot('4-progress');
await page.getByRole('heading', { name: '번역이 끝났어요' }).waitFor({ timeout: 90000 });
step('progress done: ' + (await page.locator('.count-line').innerText()));
await shot('4-progress-done', true);
// reload mid-flow: state + logs must be restored from the first SSE state event
await page.reload();
await page.getByRole('heading', { name: '번역이 끝났어요' }).waitFor();
step('logs after reload: ' + (await page.locator('.log li').count()));
await page.getByRole('button', { name: /다음: 결과 검토하기/ }).click();

await page.getByRole('table').waitFor();
await shot('5-review-problems');
step('problem rows: ' + (await page.locator('tbody tr').count()));
const failed = page.locator('tr.row-failed').first();
await failed.getByRole('button', { name: /번역 수정/ }).click();
await page.keyboard.type('직접 입력한 번역 %s');
await shot('5-review-editing');
await page.keyboard.press('Enter');
await page.getByText(/저장했어요/).waitFor();
step('edit saved');
await page.getByRole('button', { name: /^직접 수정/ }).click();
await page.locator('tr.row-human').first().waitFor();
await shot('5-review-human');
await page.getByRole('button', { name: /문제 있는 것만/ }).click();
// selected retranslate
const before = await page.locator('tr.row-failed').count();
if (before) {
  await page.locator('tr.row-failed').first().getByRole('checkbox').check();
  await page.getByRole('button', { name: /선택한 문장 다시 번역 \(1\)/ }).click();
  await page.getByRole('heading', { name: /번역하는 중이에요|번역이 끝났어요/ }).waitFor();
  await page.getByRole('heading', { name: '번역이 끝났어요' }).waitFor({ timeout: 60000 });
  step('selected retranslate finished');
  await shot('5-retranslate-selected', true);
}
await page.getByRole('button', { name: /다음: 결과 검토하기/ }).click();
await page.getByRole('table').waitFor().catch(() => {});
// filter retranslate
await page.getByRole('button', { name: /현재 필터 전체 다시 번역/ }).click();
await shot('5-review-confirm-all');
await page.getByRole('button', { name: '네, 다시 번역' }).click();
await page.getByRole('heading', { name: /번역하는 중이에요|번역이 끝났어요/ }).waitFor();
await page.getByRole('heading', { name: '번역이 끝났어요' }).waitFor({ timeout: 60000 });
step('filter retranslate finished');
await page.getByRole('button', { name: /다음: 결과 검토하기/ }).click();
await page.getByRole('button', { name: /^전체/ }).click();
await page.getByText(/1–\d+ \/ 총/).waitFor();
await shot('5-review-all');
await page.getByRole('button', { name: /다음: 리소스팩 내보내기/ }).click();

await page.getByLabel('마인크래프트 버전').waitFor();
await page.waitForFunction(() => document.querySelectorAll('#mc-version option').length > 1);
await page.getByLabel('리소스팩 이름').fill('Live_Test_Pack');
await shot('6-export', true);
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /리소스팩 다운로드/ }).click()]);
const path = await dl.path();
const files = unzipSync(new Uint8Array(readFileSync(path)));
step(`download ${dl.suggestedFilename()} entries: ${Object.keys(files).join(', ')}`);
const lang = Object.entries(files).find(([n]) => n.endsWith('ko_kr.json'));
if (lang) step('ko_kr.json keys: ' + Object.keys(JSON.parse(Buffer.from(lang[1]).toString())).length);
await page.getByText('다운로드를 시작했어요').waitFor();
await shot('6-export-done', true);

for (const [tab, wait] of [['번역 스타일', null], ['용어집', null], ['방주', '저장된 문장']]) {
  if (tab === '번역 스타일') await page.getByRole('button', { name: /설정/ }).click();
  else await page.getByRole('tab', { name: new RegExp(tab) }).click();
  if (wait) await page.getByText(wait).waitFor();
  else await page.waitForTimeout(400);
  await shot('7-settings-' + (tab === '번역 스타일' ? 'style' : tab === '용어집' ? 'glossary' : 'memory'), true);
}
await browser.close();
const bad = apiLog.filter((l) => / (4|5)\d\d$/.test(l));
console.log('API calls:', apiLog.length, 'non-2xx:', bad.join(' ; ') || 'none');
console.log(errors.length ? `CONSOLE ERRORS (${errors.length}):\n${errors.join('\n')}` : 'console errors: 0');
process.exit(errors.length ? 1 : 0);
