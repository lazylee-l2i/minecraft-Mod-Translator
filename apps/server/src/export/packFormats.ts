import type { McVersion } from '@mct/shared';

/**
 * Resource pack format by Minecraft Java version.
 * Source: https://minecraft.wiki/w/Pack_format (release table). Entries are [major, minor]; minor is 0 unless noted.
 * Versions I could not verify are intentionally absent (UI offers manual input).
 * The contract (McVersion.packFormat) is a number, so minor parts are exposed as major.minor (97.1).
 */
const RANGES: { format: number; versions: string[] }[] = [
  { format: 1, versions: ['1.8', '1.8.1', '1.8.2', '1.8.3', '1.8.4', '1.8.5', '1.8.6', '1.8.7', '1.8.8', '1.8.9'] },
  { format: 2, versions: ['1.9', '1.9.1', '1.9.2', '1.9.3', '1.9.4', '1.10', '1.10.1', '1.10.2'] },
  { format: 3, versions: ['1.11', '1.11.1', '1.11.2', '1.12', '1.12.1', '1.12.2'] },
  { format: 4, versions: ['1.13', '1.13.1', '1.13.2', '1.14', '1.14.1', '1.14.2', '1.14.3', '1.14.4'] },
  { format: 5, versions: ['1.15', '1.15.1', '1.15.2', '1.16', '1.16.1'] },
  { format: 6, versions: ['1.16.2', '1.16.3', '1.16.4', '1.16.5'] },
  { format: 7, versions: ['1.17', '1.17.1'] },
  { format: 8, versions: ['1.18', '1.18.1', '1.18.2'] },
  { format: 9, versions: ['1.19', '1.19.1', '1.19.2'] },
  { format: 12, versions: ['1.19.3'] },
  { format: 13, versions: ['1.19.4'] },
  { format: 15, versions: ['1.20', '1.20.1'] },
  { format: 18, versions: ['1.20.2'] },
  { format: 22, versions: ['1.20.3', '1.20.4'] },
  { format: 32, versions: ['1.20.5', '1.20.6'] },
  { format: 34, versions: ['1.21', '1.21.1'] },
  { format: 42, versions: ['1.21.2', '1.21.3'] },
  { format: 46, versions: ['1.21.4'] },
  { format: 55, versions: ['1.21.5'] },
  { format: 63, versions: ['1.21.6'] },
  { format: 64, versions: ['1.21.7', '1.21.8'] },
  { format: 69, versions: ['1.21.9', '1.21.10'] },
  { format: 75, versions: ['1.21.11'] },
  { format: 84, versions: ['26.1', '26.1.1', '26.1.2'] },
  { format: 88, versions: ['26.2'] },
  { format: 97.1, versions: ['26.3'] },
];

/** First pack_format that uses min_format/max_format instead of pack_format (25w31a = 65.0; first release 1.21.9). */
export const MIN_MAX_FORMAT_SINCE = 65;

function sortKey(v: string): number[] {
  return v.split('.').map(Number);
}

export function listVersions(): McVersion[] {
  const out: McVersion[] = [];
  for (const r of RANGES) for (const v of r.versions) out.push({ version: v, packFormat: r.format, legacyLang: sortKey(v)[0] === 1 && (sortKey(v)[1] ?? 0) <= 12 });
  return out.sort((a, b) => {
    const x = sortKey(a.version);
    const y = sortKey(b.version);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (y[i] ?? 0) - (x[i] ?? 0);
      if (d) return d;
    }
    return 0;
  });
}

export function findVersion(v: string): McVersion | undefined {
  return listVersions().find((x) => x.version === v);
}

/** Format value for pack.mcmeta min_format/max_format: integer when minor is 0, else [major, minor]. */
export function formatValue(format: number): number | [number, number] {
  const major = Math.floor(format);
  const minor = Math.round((format - major) * 10);
  return minor === 0 ? major : [major, minor];
}

export function buildPackMeta(format: number, description: string): unknown {
  if (format >= MIN_MAX_FORMAT_SINCE) {
    // pack.mcmeta wiki: min_format/max_format accept an integer or [major, minor]; a single integer max means any minor.
    return { pack: { min_format: formatValue(format), max_format: Math.floor(format), description } };
  }
  return { pack: { pack_format: format, description } };
}

/** .lang code case: <=1.10 (resource pack format <=2) uses ko_KR, 1.11+ (format 3+) uses lowercase ko_kr. */
export function legacyLangUppercase(format: number): boolean {
  return format <= 2;
}
