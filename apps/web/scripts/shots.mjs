// Usage: node scripts/shots.mjs [baseUrl]. Walks every screen at 1280 and 390 px and saves screenshots.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:5173';
const outDir = new URL('../screenshots/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
mkdirSync(outDir, { recursive: true });
const errors = [];
const browser = await chromium.launch();

for (const [name, width, height] of [['desktop', 1280, 860], ['mobile', 390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, locale: 'ko-KR' });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && errors.push(`[${name}] ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`[${name}] pageerror ${e.message}`));
  const shot = (id) => page.screenshot({ path: `${outDir}${name}-${id}.png`, fullPage: !id.startsWith('5-') });

  await page.goto(`${base}/#/engine`);
  await page.getByText('구독형 도구').waitFor();
  await shot('1-engine-empty');
  await page.getByRole('radio', { name: /Claude Code/ }).check();
  await shot('1-engine-cli');
  await page.getByRole('radio', { name: /Anthropic/ }).check();
  await page.getByLabel('API 키', { exact: true }).fill('sk-demo');
  await page.getByRole('button', { name: '연결 테스트' }).click();
  await page.getByText(/연결됐어요/).waitFor();
  await shot('1-engine-api');
  await page.getByRole('radio', { name: /Claude Code/ }).check();
  await page.getByRole('button', { name: /다음: 모드 올리기/ }).click();

  await page.getByText('아직 올린 모드가 없어요').waitFor();
  await shot('2-mods-empty');
  await page.setInputFiles('#mod-files', [
    { name: 'create-fabric.jar', mimeType: 'application/java-archive', buffer: Buffer.from('x') },
    { name: 'iron-chests.jar', mimeType: 'application/java-archive', buffer: Buffer.from('x') },
    { name: 'broken-mod.jar', mimeType: 'application/java-archive', buffer: Buffer.from('x') },
  ]);
  await page.getByRole('heading', { name: 'Iron Chests' }).waitFor();
  await shot('2-mods-list');
  await page.getByRole('button', { name: /다음: 옵션 정하기/ }).click();

  await page.getByRole('heading', { name: '번역 방식을 정하세요' }).waitFor();
  await page.locator('summary', { hasText: '고급 설정' }).click();
  await shot('3-options');
  await page.getByRole('button', { name: '번역 시작' }).click();

  await page.getByText(/번역하는 중이에요/).waitFor();
  await page.waitForTimeout(1500);
  await shot('4-progress-running');
  await page.getByRole('heading', { name: '번역이 끝났어요' }).waitFor({ timeout: 60000 });
  await shot('4-progress-done');
  await page.getByRole('button', { name: /다음: 결과 검토하기/ }).click();

  await page.getByRole('table').waitFor();
  await shot('5-review-problems');
  const flagged = page.locator('tr.row-flagged').first();
  await flagged.getByRole('button', { name: /번역 수정/ }).click();
  await flagged.scrollIntoViewIfNeeded();
  await shot('5-review-editing-warning');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^전체/ }).click();
  await page.getByText(/1–100/).waitFor();
  await shot('5-review-all');
  await page.getByRole('button', { name: /다음: 리소스팩 내보내기/ }).click();

  await page.getByLabel('마인크래프트 버전').waitFor();
  await page.waitForTimeout(300);
  await shot('6-export');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /리소스팩 다운로드/ }).click()]);
  await page.getByText('다운로드를 시작했어요').waitFor();
  await shot('6-export-done');
  writeFileSync(`${outDir}.last-download.txt`, dl.suggestedFilename());

  await page.getByRole('button', { name: /설정/ }).click();
  await page.getByLabel('번역 스타일 가이드').waitFor();
  await shot('7-settings-style');
  await page.getByRole('tab', { name: '용어집' }).click();
  await page.getByRole('button', { name: '용어 추가' }).click();
  await shot('7-settings-glossary');
  await page.getByRole('tab', { name: /방주/ }).click();
  await page.getByText('저장된 문장').waitFor();
  await shot('7-settings-memory');
  await ctx.close();
}
await browser.close();
console.log(errors.length ? `CONSOLE ERRORS (${errors.length}):\n${errors.join('\n')}` : 'console errors: 0');
process.exit(errors.length ? 1 : 0);
