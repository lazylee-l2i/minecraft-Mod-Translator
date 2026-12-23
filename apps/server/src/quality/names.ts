/** Classification of "name" keys (translated first in phase 1) vs. descriptive text (phase 2). */

const NAME_PREFIX = /^(item|block|entity|effect|enchantment|biome|tile|fluid|fluid_type|mob_effect|potion)\./;
const DESC_SUFFIX =
  /\.(desc|description|descriptions|tooltip|tooltips|lore|info|text|message|messages|flavor|flavour|subtitle|usage|detail|details|hint|title|warning|error|jei|emi|rei)(\.|$)/i;

export function isNameKey(key: string, source: string): boolean {
  if (!NAME_PREFIX.test(key)) return false;
  if (DESC_SUFFIX.test(key)) return false;
  if (source.length > 60 || source.split(/\s+/).length > 7) return false;
  return true;
}

export function categoryHint(key: string): string {
  const k = key.toLowerCase();
  if (/^(item|tile|block)\./.test(k) && !DESC_SUFFIX.test(k)) return '아이템/블록 이름';
  if (/^entity\./.test(k)) return '개체(몹) 이름';
  if (/^(effect|mob_effect)\./.test(k)) return '효과 이름';
  if (/^enchantment\./.test(k)) return '마법 부여 이름';
  if (/^biome\./.test(k)) return '생물 군계 이름';
  if (/tooltip|lore|desc/.test(k)) return '툴팁/설명';
  if (/advancement|quest/.test(k)) return '발전 과제';
  if (/^(gui|screen|menu|button|config)/.test(k)) return 'UI/GUI';
  if (/subtitle|sound/.test(k)) return '자막';
  return '';
}
