import type { GlossaryTerm } from '@mct/shared';
/**
 * Hand-curated vanilla Minecraft terms (official Korean naming). Intentionally short; terms I am not
 * sure about are left out. NOT a copy of Mojang's language files.
 */
const RAW: [string, string][] = [
  // dimensions / world
  ['Redstone', '레드스톤'], ['Nether', '네더'], ['The End', '디 엔드'], ['End', '엔드'], ['Overworld', '오버월드'],
  ['Bedrock', '기반암'], ['Obsidian', '흑요석'], ['Cobblestone', '조약돌'], 
  // crafting / stations
  ['Crafting Table', '제작대'], ['Furnace', '화로'], ['Blast Furnace', '용광로'], ['Smoker', '훈연기'],
  ['Anvil', '모루'], ['Enchanting Table', '마법 부여대'], ['Brewing Stand', '양조대'], 
  ['Cauldron', '가마솥'],
  ['Beacon', '신호기'], 
  // redstone devices / storage
  ['Chest', '상자'], ['Ender Chest', '엔더 상자'], ['Barrel', '통'], ['Hopper', '깔때기'], ['Dispenser', '발사기'],
  ['Piston', '피스톤'], ['Sticky Piston', '끈끈이 피스톤'], ['Observer', '관측기'],
  ['Comparator', '비교기'], ['Repeater', '중계기'], ['Redstone Torch', '레드스톤 횃불'], ['Redstone Lamp', '레드스톤 조명'],
  ['TNT', 'TNT'],
  ['Shulker Box', '셜커 상자'], ['Minecart', '광산 수레'],
  // materials
  ['Diamond', '다이아몬드'], ['Emerald', '에메랄드'], ['Gold Ingot', '금 주괴'], ['Iron Ingot', '철 주괴'],
  ['Netherite Ingot', '네더라이트 주괴'], ['Netherite', '네더라이트'],
  ['Coal', '석탄'], ['Charcoal', '숯'], ['Lapis Lazuli', '청금석'], ['Quartz', '석영'], 
  ['Iron Ore', '철 광석'], ['Ancient Debris', '고대 잔해'],
  ['Glowstone', '발광석'], ['Soul Sand', '영혼 모래'], 
  ['Bone Meal', '뼛가루'], ['Gunpowder', '화약'], ['Blaze Rod', '블레이즈 막대'], 
  ['Slimeball', '슬라임 덩어리'], ['Nether Star', '네더의 별'], 
  ['Oak', '참나무'], 
  // items
  ['Ender Pearl', '엔더 진주'], ['Eye of Ender', '엔더의 눈'], ['Elytra', '겉날개'], ['Trident', '삼지창'],
  ['Bow', '활'], ['Crossbow', '쇠뇌'], ['Arrow', '화살'],
  ['Sword', '검'], ['Pickaxe', '곡괭이'], ['Axe', '도끼'], ['Shovel', '삽'], ['Helmet', '투구'],
  ['Chestplate', '흉갑'], ['Leggings', '바지'], ['Boots', '부츠'], 
  ['Compass', '나침반'], 
  ['Spawn Egg', '생성 알'], ['Book', '책'], 
  ['Torch', '횃불'], 
  ['Potion', '물약'], 
  // mobs
  ['Creeper', '크리퍼'], ['Zombie', '좀비'], ['Skeleton', '스켈레톤'], ['Spider', '거미'], 
  ['Villager', '주민'], ['Iron Golem', '철 골렘'], 
  ['Wither', '위더'], ['Ender Dragon', '엔더 드래곤'], ['Enderman', '엔더맨'], ['Ghast', '가스트'], ['Blaze', '블레이즈'],
  ['Piglin', '피글린'], 
  ['Dropper', '공급기'], ['Redstone Dust', '레드스톤 가루'], ['Lever', '레버'], ['Pressure Plate', '압력판'], ['Shield', '방패'],
  ['Totem of Undying', '불사의 토템'], ['Bucket', '양동이'], ['Hoe', '괭이'], ['Fishing Rod', '낚싯대'], ['Sand', '모래'], ['Gravel', '자갈'],
  ['Warden', '워든'], ['Shulker', '셜커'], ['Phantom', '팬텀'], ['Guardian', '수호자'], ['Sapling', '묘목'], ['Enchanted Book', '마법이 부여된 책'],
  // game terms
  ['Experience', '경험치'], ['Hunger', '허기'], ['Inventory', '인벤토리'], ['Durability', '내구도'],
  ['Creative Mode', '크리에이티브 모드'], ['Survival Mode', '서바이벌 모드'], 
  ['Enchanting', '마법 부여'], ['Enchantment', '마법 부여'],
  // effects
  ['Speed', '신속'], ['Slowness', '구속'], ['Regeneration', '재생'],
  // enchantments
  ['Sharpness', '날카로움'], ['Protection', '보호'], 
  ['Unbreaking', '내구성'],
  ['Mending', '수선'], ['Efficiency', '효율'], ['Fortune', '행운'], ['Silk Touch', '섬세한 손길'], 
  ['Infinity', '무한'], 
];
export const BUILTIN_GLOSSARY: GlossaryTerm[] = RAW.map(([source, target], i) => ({
  id: `builtin-${i}`,
  source,
  target,
  caseSensitive: false,
}));
export interface GlossaryPair {
  source: string;
  target: string;
  caseSensitive: boolean;
}
const WORD = /[\p{L}\p{N}]+/gu;
const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * Finds which terms occur in a set of source strings. Terms are indexed by their first word, so a modpack-sized
 * glossary (tens of thousands of names) costs no more per lookup than a small one.
 */
export class GlossaryMatcher {
  private index = new Map<string, { pair: GlossaryPair; offset: number }[]>();

  /**
   * @param layers lowest priority first (builtin, mod, user)
   * @param base shared matcher below all layers
   */
  constructor(layers: GlossaryPair[][], private base?: GlossaryMatcher) {
    const bySource = new Map<string, GlossaryPair>();
    for (const layer of layers) for (const p of layer) bySource.set(p.source.toLowerCase(), p);
    for (const pair of bySource.values()) {
      const first = pair.source.match(/[\p{L}\p{N}]+/u);
      if (!first) continue;
      const word = first[0].toLowerCase();
      const list = this.index.get(word);
      const term = { pair, offset: first.index! };
      if (list) list.push(term);
      else this.index.set(word, [term]);
    }
  }

  private collect(texts: string[], out: Map<string, GlossaryPair>): void {
    this.base?.collect(texts, out);
    for (const text of texts) {
      for (const m of text.matchAll(WORD)) {
        for (const { pair, offset } of this.index.get(m[0].toLowerCase()) ?? []) {
          const start = m.index - offset;
          const end = start + pair.source.length;
          if (start < 0 || (offset > 0 && isWordChar(text[start - 1])) || isWordChar(text[end])) continue;
          const found = text.slice(start, end);
          if (pair.caseSensitive ? found === pair.source : found.toLowerCase() === pair.source.toLowerCase()) out.set(pair.source.toLowerCase(), pair);
        }
      }
    }
  }

  find(texts: string[], max = 60): GlossaryPair[] {
    const hits = new Map<string, GlossaryPair>();
    this.collect(texts, hits);
    return [...hits.values()].sort((a, b) => b.source.length - a.source.length).slice(0, max);
  }
}
