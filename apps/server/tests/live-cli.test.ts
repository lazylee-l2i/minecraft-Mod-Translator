import { describe, expect, it } from 'vitest';
import { CliProvider, claudeSpec } from '../src/providers/cli';
import { buildTranslatePrompt } from '../src/quality/prompt';
import { DEFAULT_STYLE_GUIDE } from '../src/quality/styleGuide';
import { parseJsonObject } from '../src/quality/validate';

/** Real claude CLI call (uses the subscription). Only runs with MCT_LIVE_CLI=1. */
describe.skipIf(process.env.MCT_LIVE_CLI !== '1')('live claude-cli smoke', () => {
  it('translates 3 short entries', async () => {
    const p = new CliProvider(claudeSpec(undefined, 180_000));
    const items = { 'item.t.pearl_blade': 'Ender Pearl Blade', 'tooltip.t.hits': '⟦0⟧Deals ⟦1⟧ extra damage', 'gui.t.cancel': 'Cancel' };
    const prompt = buildTranslatePrompt({
      modName: 'Test Mod', modId: 't', sourceLang: 'en_us', targetLang: 'ko_kr', styleGuide: DEFAULT_STYLE_GUIDE,
      glossary: [{ source: 'Ender Pearl', target: '엔더 진주' }], items,
    });
    const text = await p.translate(prompt, { id: 'claude-cli', model: process.env.MCT_LIVE_MODEL || 'haiku' });
    console.log('LIVE OUTPUT:', text);
    const parsed = parseJsonObject(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(Object.keys(parsed.value).sort()).toEqual(Object.keys(items).sort());
      expect(String(parsed.value['tooltip.t.hits'])).toMatch(/⟦0⟧[\s\S]*⟦1⟧/);
    }
  });
});
