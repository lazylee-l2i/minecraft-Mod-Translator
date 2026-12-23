// Asserts no horizontal overflow at 390px on every screen. Needs a VITE_MOCK=1 dev server.
// Usage: VITE_MOCK=1 npx vite --port 5174 & node scripts/width-check.mjs http://localhost:5174
import { chromium } from '@playwright/test';

const base = process.argv[2] ?? 'http://localhost:5174';
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const results = [];
const check = async (label) => {
  await page.waitForTimeout(250);
  const w = await page.evaluate(() => document.documentElement.scrollWidth);
  results.push([label, w]);
};

await page.goto(`${base}/#/engine`);
await page.getByText('구독형 도구').waitFor();
await check('engine (empty)');
await page.getByRole('radio', { name: /Claude Code/ }).check();
await check('engine (selected)');
await page.getByRole('radio', { name: /Anthropic/ }).check();
await check('engine (api)');
await page.getByRole('radio', { name: /Claude Code/ }).check();
await page.getByRole('button', { name: /다음: 모드 올리기/ }).click();
await page.getByText('아직 올린 모드가 없어요').waitFor();
await check('mods (empty)');
await page.setInputFiles('#mod-files', [
  { name: 'a-very-long-mod-name-for-overflow-testing-1.20.1-fabric.jar', mimeType: 'application/java-archive', buffer: Buffer.from('x') },
  { name: 'broken-mod.jar', mimeType: 'application/java-archive', buffer: Buffer.from('x') },
]);
await page.getByRole('list').locator('.mod-row').first().waitFor();
await check('mods (list)');
await page.getByRole('button', { name: /다음: 옵션 정하기/ }).click();
await page.getByRole('heading', { name: '번역 방식을 정하세요' }).waitFor();
await page.locator('summary', { hasText: '고급 설정' }).click();
await check('options');
await page.getByRole('button', { name: '번역 시작' }).click();
await page.getByText(/번역하는 중이에요/).waitFor();
await page.waitForTimeout(1200);
await check('progress (running)');
await page.getByRole('heading', { name: '번역이 끝났어요' }).waitFor({ timeout: 60000 });
await check('progress (done)');
await page.getByRole('button', { name: /다음: 결과 검토하기/ }).click();
await page.getByRole('table').waitFor();
await check('review (problems)');
await page.locator('tr.row-flagged').first().getByRole('button', { name: /번역 수정/ }).click();
await check('review (editing)');
await page.keyboard.press('Escape');
await page.getByRole('button', { name: /^전체/ }).click();
await page.getByText(/1–100/).waitFor();
await check('review (all)');
await page.getByRole('button', { name: /다음: 리소스팩 내보내기/ }).click();
await page.getByLabel('마인크래프트 버전').waitFor();
await page.getByLabel('마인크래프트 버전').selectOption('__custom__');
await check('export');
await page.getByRole('button', { name: /설정/ }).click();
await page.getByLabel('번역 스타일 가이드').waitFor();
await check('settings (style)');
await page.getByRole('tab', { name: '용어집' }).click();
await page.getByRole('button', { name: '용어 추가' }).click();
await check('settings (glossary)');
await page.getByRole('tab', { name: /방주/ }).click();
await page.getByText('저장된 문장').waitFor();
await check('settings (memory)');
await browser.close();

let bad = 0;
for (const [label, w] of results) {
  const ok = w <= 390;
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  scrollWidth=${w}  ${label}`);
}
process.exit(bad ? 1 : 0);
