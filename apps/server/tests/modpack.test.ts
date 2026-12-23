import fs from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Entry, JobState, ModSummary } from '@mct/shared';
import { buildApp } from '../src/app';
import { parseLangJson } from '../src/jar/analyze';
import { isVanillaString } from '../src/jar/vanilla';
import { analyzeModpack } from '../src/modpack/analyze';
import { extractKubeJs } from '../src/modpack/kubejs';
import { applyLiterals, isDisplayText } from '../src/modpack/literals';
import { extractQuestLang, extractQuestLiterals } from '../src/modpack/snbt';
import { makeBatches, promptKeys, runPipeline, type PipelineEntry } from '../src/quality/pipeline';
import { validateTranslation } from '../src/quality/validate';
import { INPUT_MARK } from '../src/quality/prompt';
import { makeJar, multipart, tmpDir } from './helpers';

const translateAll = (entries: Map<string, string>) => new Map([...entries].map(([k, v]) => [k, `한글 ${v}`]));

describe('display text detection', () => {
  it('ignores keys, ids, image tags and expressions', () => {
    for (const s of ['{pack.quest.1.title}', 'pack.quest.1.title', 'minecraft:stone', '#forge:ingots', '{image:pack:textures/a.png width:100 height:50}', '&a', '', ' ', '123', '${count}', '%s']) {
      expect(isDisplayText(s), s).toBe(false);
    }
    for (const s of ['Mastery', '§7§lDeceased§c§lCraft§r', 'You have ${n} points', '1GB Ram Stick', 'Mr. Smith']) expect(isDisplayText(s), s).toBe(true);
  });
});

describe('KubeJS scripts', () => {
  it('turns names of created items into language keys', () => {
    const { lang, entries } = extractKubeJs(`
      StartupEvents.registry('item', event => {
        event.create('ram').displayName('1GB Ram Stick').maxStackSize(16)
        event.create('mypack:big/gear').displayName("Big Gear")
        event.create('steel_ingot')
      })
      StartupEvents.registry('block', e => { e.create('machine_frame').displayName('Machine Frame') })
      onEvent('item.registry', event => { event.create('old_item').displayName('Old Item') })
    `);
    expect(Object.fromEntries(lang.get('kubejs')!)).toEqual({
      'item.kubejs.ram': '1GB Ram Stick', 'item.kubejs.steel_ingot': 'Steel Ingot', 'block.kubejs.machine_frame': 'Machine Frame', 'item.kubejs.old_item': 'Old Item',
    });
    expect(Object.fromEntries(lang.get('mypack')!)).toEqual({ 'item.mypack.big.gear': 'Big Gear' });
    expect(entries.size).toBe(0);
  });

  it('names built from a variable or fixed by formattedDisplayName are replaced in the script', () => {
    const { lang, entries } = extractKubeJs(`StartupEvents.registry('item', event => {
      ids.forEach(id => event.create(id).displayName('Mystery Item'))
      event.create('fancy').displayName('Fancy Name').formattedDisplayName()
      event.create('x_' + n).displayName('Part ' + n)
    })`);
    expect(lang.size).toBe(0);
    expect([...entries.values()]).toEqual(['Mystery Item', 'Fancy Name']);
  });

  it('collects tooltips and messages but no ids, comments, commands or concatenated pieces', () => {
    const src = `// player.tell('Commented out')
/* event.add('x', 'Also commented') */
ItemEvents.tooltip(event => {
  event.add('minecraft:stick', 'A simple stick')
  event.add(['a:b', 'c:d'], [Text.of('First line').gold(), Text.translate('some.key'), "It's second"])
  event.addAdvanced('minecraft:bow', (item, adv, text) => { text.add(1, Text.gray('Hold shift')) })
})
ItemEvents.rightClicked('minecraft:clock', event => {
  const re = /it's "quoted"/g
  event.player.tell(Text.red('Not now!'))
  event.player.tell(\`You have \${event.count} points\`)
  event.player.tell('Hello ' + event.player.name)
  event.server.runCommandSilent('say Hello there')
  event.player.tell({ translate: 'x.y.z' })
  if (event.item.id == 'minecraft:clock') console.log('Debug text here')
})
ClientEvents.lang('en_us', event => { event.add('mypack', 'mypack.greeting', 'Welcome!'); event.renameItem('minecraft:stick', 'Twig') })`;
    const { source, entries, lang } = extractKubeJs(src);
    expect([...entries.values()].sort()).toEqual(['A simple stick', 'First line', 'Hold shift', "It's second", 'Not now!', 'You have ${event.count} points']);
    expect(lang.get('mypack')!.get('mypack.greeting')).toBe('Welcome!');
    expect(lang.get('minecraft')!.get('item.minecraft.stick')).toBe('Twig');

    const out = applyLiterals(source, new Map([...entries].map(([k, v]) => [k, v === 'A simple stick' ? '그냥 "막대기"\n\'진짜\'로' : `한글 ${v}`])));
    expect(out).toContain(`event.add('minecraft:stick', '그냥 "막대기"\\n\\'진짜\\'로')`);
    expect(out).toContain('`한글 You have ${event.count} points`');
    expect(out).toContain(`"한글 It's second"`);
    // everything else is untouched
    expect(out.split('\n').length).toBe(src.split('\n').length);
    expect(out).toContain("event.player.tell('Hello ' + event.player.name)");
    expect(out).toContain("// player.tell('Commented out')");
    new Function(out.replace(/ItemEvents|ClientEvents/g, 'globalThis.$x')); // still valid JavaScript
  });
});

describe('KubeJS: only what players read', () => {
  const texts = (body: string) => [...extractKubeJs(`ItemEvents.tooltip(e => { ${body} })`).entries.values()].sort();
  it.each<[string, string[]]>([
    ["e.add('a:b', Text.of('Very rare').color('red'))", ['Very rare']],
    ["e.add('a:b', Text.of('Click').color('#FFAA00').clickRunCommand('/home base').clickOpenUrl('https://example.com/a b').insertion('give me'))", ['Click']],
    ["e.add('a:b', Text.of('Level').append(' and more').append(i.nbt.getInt('Level')))", [' and more', 'Level']],
    ["e.add('a:b', item.id == 'Foo Bar' ? 'Yes please' : 'No thanks')", ['No thanks', 'Yes please']],
    ["e.add('a:b', names['Some Name'])", []],
    ["e.add(['a:b', 'Not Text'], ['line one', Text.gold('line two'), { text: 'line three', color: 'Dark Red' }])", ['line one', 'line three', 'line two']],
    ["e.addAdvanced('a:b', (item, adv, text) => { seen.add('Some Key'); text.add('Shown here'); if (item.nbt.contains('Owner Name')) text.add(1, 'Owned item') })", ['Owned item', 'Shown here']],
    ["e.addAdvanced('a:b', function (item, adv, lines) { lines.add('Old style') })", ['Old style']],
    ["let s = new Set(); s.add('Internal Key'); s.add('x', 'Internal Value')", []],
  ])('%s', (body, expected) => expect(texts(body)).toEqual(expected));

  it('messages: both branches of a condition, never the comparison', () => {
    const { entries } = extractKubeJs("e.player.tell(mode === 'Hard Mode' ? 'It is hard' : 'It is easy'); e.player.tell(Text.of(name == 'Bob Smith'))");
    expect([...entries.values()]).toEqual(['It is hard', 'It is easy']);
  });

  it('handles Windows line continuations and very long scripts', () => {
    const src = "e.player.tell('line one \\\r\nline two')\r\n";
    const { source, entries } = extractKubeJs(src);
    expect([...entries.values()]).toEqual(['line one line two']);
    expect(applyLiterals(source, new Map([...entries.keys()].map((k) => [k, '한 줄'])))).toBe("e.player.tell('한 줄')\r\n");
    const t = Date.now();
    const big = extractKubeJs(`ItemEvents.tooltip(e => {\n${Array.from({ length: 30000 }, (_, i) => `e.add('a:${i}', 'Tooltip text ${i}')`).join('\n')}\n})`);
    expect(big.entries.size).toBe(30000);
    expect(Date.now() - t).toBeLessThan(5000);
  });
});

describe('FTB Quests', () => {
  const quest = `{
	default_hide_dependency_lines: false
	title: "Getting Started"
	quests: [
		{
			description: ["{pack.quest.lang}", "", "Say \\"hi\\" to &aeveryone&r.", "{image:pack:textures/q.png width:10 height:10}"]
			id: "0A1B"
			icon: { Count: 1b, id: "minecraft:stick", tag: { display: { Name: "x" }, title: "Ignored Item Title" } }
			tasks: [{ id: "0C", type: "item", item: "minecraft:stick", title: "[\\"\\",{\\"text\\":\\"Click me\\",\\"color\\":\\"red\\"}]" }]
			x: 1.5d, y: -2.0d
		}
	]
}`;
  it('extracts literal text only and writes it back in place', () => {
    const { source, entries } = extractQuestLiterals(quest);
    expect(Object.fromEntries(entries)).toEqual({
      title: 'Getting Started',
      'quests.0A1B.description.2': 'Say "hi" to &aeveryone&r.',
      'quests.0A1B.tasks.0C.title~1.text': 'Click me',
    });
    const out = applyLiterals(source, translateAll(entries));
    expect(out).toContain('title: "한글 Getting Started"');
    expect(out).toContain('"한글 Say \\"hi\\" to &aeveryone&r."');
    expect(out).toContain('"{pack.quest.lang}"');
    expect(out).toContain('title: "[\\"\\",{\\"text\\":\\"한글 Click me\\",\\"color\\":\\"red\\"}]"');
    expect(Object.fromEntries(extractQuestLiterals(out).entries)).toEqual(Object.fromEntries(translateAll(entries)));
  });
  it('reads the 1.21 quest language file and reports broken files', () => {
    const { entries } = extractQuestLang('{\n quest.0A.title: "Start"\n quest.0A.quest_desc: ["Line one", "", "Line two"]\n}');
    expect(Object.fromEntries(entries)).toEqual({ 'quest.0A.title': 'Start', 'quest.0A.quest_desc.0': 'Line one', 'quest.0A.quest_desc.2': 'Line two' });
    expect(() => extractQuestLiterals('{ title: "open')).toThrow();
    expect(() => extractQuestLiterals('['.repeat(5000))).toThrow();
  });
});

const jarOf = (id: string, en: Record<string, string>, ko?: Record<string, string>) =>
  makeJar({
    'fabric.mod.json': JSON.stringify({ id, version: '1.0.0', name: id.toUpperCase() }),
    [`assets/${id}/lang/en_us.json`]: JSON.stringify(en),
    ...(ko ? { [`assets/${id}/lang/ko_kr.json`]: JSON.stringify(ko) } : {}),
  });

const packFiles = (): Record<string, string | Uint8Array> => ({
  'manifest.json': JSON.stringify({ manifestType: 'minecraftModpack', name: 'Demo Pack', version: '2.0', overrides: 'overrides', minecraft: { version: '1.20.1', modLoaders: [{ id: 'forge-47.4.10' }] }, files: [{ projectID: 1 }, { projectID: 2 }] }),
  'overrides/mods/alpha.jar': new Uint8Array(jarOf('alpha', { 'item.alpha.rod': 'Rod', 'item.alpha.orb': 'Orb', 'item.alpha.gem': 'Gem', 'item.alpha.cog': 'Cog' }, { 'item.alpha.rod': '막대', 'item.alpha.orb': '구슬' })),
  'overrides/mods/broken.jar': 'not a zip',
  // the pack renames the orb, repeats the rod unchanged and ships its own Korean for the gem
  'overrides/kubejs/assets/alpha/lang/en_us.json': JSON.stringify({ 'item.alpha.orb': 'Cursed Orb', 'item.alpha.rod': 'Rod' }),
  'overrides/kubejs/assets/alpha/lang/ko_kr.json': JSON.stringify({ 'item.alpha.gem': '팩 보석' }),
  'overrides/kubejs/assets/beta/lang/zh_cn.json': JSON.stringify({ 'item.beta.x': '某物' }),
  'overrides/kubejs/assets/minecraft/lang/en_us.json': JSON.stringify({ 'block.minecraft.stone': 'Stone', 'item.minecraft.stick': 'Sacred Twig' }),
  'overrides/kubejs/startup_scripts/items.js': "StartupEvents.registry('item', e => { e.create('coin').displayName('Lucky Coin') })",
  'overrides/kubejs/server_scripts/chat.js': "PlayerEvents.loggedIn(e => { e.player.tell('Welcome to the pack!') })",
  'overrides/config/ftbquests/quests/chapters/one.snbt': '{ id: "01"\n title: "First Steps" }',
  'overrides/config/ftbquests/quests/chapters/credits.snbt': '{ id: "02"\n title: "Some Person" }',
  'overrides/patchouli_books/guide/en_us/entries/a.json': JSON.stringify({ name: 'Basics', pages: [{ type: 'text', text: 'Read this.' }] }),
  'overrides/resourcepacks/extra.zip': new Uint8Array(makeJar({ 'pack.mcmeta': '{}', 'assets/gamma/lang/en_us.json': JSON.stringify({ 'item.gamma.y': 'Yarn' }) })),
  'overrides/saves/world/config/assets/zeta/lang/en_us.json': JSON.stringify({ a: 'Should be ignored' }),
});

describe('modpack analysis', () => {
  it('collects pack-level text from every place and skips vanilla, foreign-only and save data', () => {
    const { data, jars } = analyzeModpack(makeJar(packFiles()), 'demo.zip', 'u1');
    expect(data).toMatchObject({ name: 'Demo Pack', version: '2.0', loader: 'forge' });
    expect(data.summary.pack).toEqual({ format: 'curseforge', mcVersion: '1.20.1', listedMods: 2, bundledMods: 2 });
    expect(jars.map((j) => j.fileName).sort()).toEqual(['alpha.jar', 'broken.jar']);
    const all = data.files.flatMap((f) => [...f.entries].map(([k, v]) => `${f.kind}|${f.namespace}|${k}=${v}`)).sort();
    expect(all).toEqual([
      'lang|alpha|item.alpha.orb=Cursed Orb', 'lang|alpha|item.alpha.rod=Rod', 'lang|gamma|item.gamma.y=Yarn', 'lang|kubejs|item.kubejs.coin=Lucky Coin',
      'lang|minecraft|item.minecraft.stick=Sacred Twig', 'patchouli|guide|name=Basics', 'patchouli|guide|pages.0.text=Read this.',
      'quest|ftbquests|title=First Steps', 'script|kubejs|L1.0=Welcome to the pack!',
    ]);
    expect(data.warnings.join()).toContain('beta');
    expect(data.packExisting!.get('alpha')!.get('item.alpha.gem')).toBe('팩 보석');
  });

  it('reads Modrinth packs, plain instance folders and refuses unrelated zips', () => {
    const mr = analyzeModpack(makeJar({
      'modrinth.index.json': JSON.stringify({ name: 'MR', versionId: '1', dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16' }, files: [{ path: 'mods/a.jar' }, { path: 'resourcepacks/b.zip' }] }),
      'overrides/kubejs/assets/a/lang/en_us.json': '{"a.b":"Low"}', 'client-overrides/kubejs/assets/a/lang/en_us.json': '{"a.b":"High"}',
    }), 'x.mrpack', 'u');
    expect(mr.data).toMatchObject({ name: 'MR', loader: 'fabric', summary: { pack: { format: 'modrinth', mcVersion: '1.21.1', listedMods: 1 } } });
    expect([...mr.data.files[0]!.entries.values()]).toEqual(['High']);
    const inst = analyzeModpack(makeJar({
      'My Pack/minecraftinstance.json': JSON.stringify({ name: 'My Pack', gameVersion: '1.19.2', baseModLoader: { name: 'forge-43.2.0' } }),
      'My Pack/kubejs/assets/a/lang/en_us.json': '{"a.b":"Text"}',
    }), 'f.zip', 'u');
    expect(inst.data).toMatchObject({ name: 'My Pack', loader: 'forge', summary: { totalEntries: 1, pack: { format: 'folder', mcVersion: '1.19.2' } } });
    expect(() => analyzeModpack(makeJar({ 'readme.txt': 'hi' }), 'x.zip', 'u')).toThrow(/모드팩/);
  });

  it('recognizes vanilla strings and relaxed JSON', () => {
    expect(isVanillaString('minecraft', 'block.minecraft.stone', 'Stone')).toBe(true);
    expect(isVanillaString('minecraft', 'block.minecraft.stone', 'Rock')).toBe(false);
    expect(isVanillaString('other', 'block.minecraft.stone', 'Stone')).toBe(false);
    expect(Object.fromEntries(parseLangJson('{\n// note\n"a": "x // not a comment, }", /* b */\n"b": "line\nbreak",\n}'))).toEqual({ a: 'x // not a comment, }', b: 'line\nbreak' });
  });
});

describe('batching for many mods', () => {
  const e = (mod: string, file: string, key: string, source: string): PipelineEntry => ({
    id: `${mod}|${file}|${key}`, groupId: `${mod}\u0000${file}`, modKey: mod, modName: mod, modId: mod, sourceLang: 'en_us', key, source, target: null, status: 'pending', issues: [],
  });
  it('puts leftovers of small mods into shared requests with unique keys', () => {
    const list = [...Array.from({ length: 30 }, (_, i) => e(`m${i}`, 'book/a.json', 'pages.0.text', `Text ${i}`)), ...Array.from({ length: 25 }, (_, i) => e('big', 'f', `k${i}`, `T${i}`))];
    const batches = makeBatches(list, 40);
    expect(batches.map((b) => b.length)).toEqual([25, 30]);
    expect(new Set(promptKeys(batches[1]!).values()).size).toBe(30);
  });

  it('translates identical text once, shares names across mods and keeps outer spaces', async () => {
    const list = [
      e('a', 'f', 'item.a.furnace', 'Netherforge Kiln'), e('b', 'f', 'item.b.furnace', 'Netherforge Kiln'),
      e('pack', 'q', 'quest.1', 'Craft a Netherforge Kiln now'), e('b', 'f', 'gui.b.speed', 'Speed: '),
    ];
    const prompts: string[] = [];
    await runPipeline(list, { targetLang: 'ko_kr', mode: 'all', useMemory: false, twoPhase: true, reviewPass: false, batchSize: 40, concurrency: 1 }, {
      llm: async (p) => {
        prompts.push(p.user);
        const input = JSON.parse(p.user.slice(p.user.lastIndexOf(INPUT_MARK) + INPUT_MARK.length)) as Record<string, string>;
        return JSON.stringify(Object.fromEntries(Object.entries(input).map(([k, v]) => [k, `번역 ${v.trim()}`])));
      },
      builtinGlossary: [], userGlossary: [], styleGuide: '', signal: new AbortController().signal,
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]!.match(/Netherforge Kiln/g)).toHaveLength(1);
    expect(list.map((x) => x.target)).toEqual(['번역 Netherforge Kiln', '번역 Netherforge Kiln', '번역 Craft a Netherforge Kiln now', '번역 Speed: ']);
    expect(prompts[1]).toContain('Netherforge Kiln => 번역 Netherforge Kiln');
    expect(validateTranslation({ value: '속도:', maskedSource: ' Speed: ', tokens: [], targetLang: 'ko_kr' }).target).toBe(' 속도: ');
  });
});

describe('modpack over HTTP', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let base = '';
  const dataDir = tmpDir('mct-pack-');
  beforeAll(async () => {
    app = (await buildApp({ dataDir, enableMock: true, port: 0 })).app;
    await app.listen({ host: '127.0.0.1', port: 0 });
    base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const post = (p: string, body: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const upload = async (name: string, data: Buffer) => {
    const m = multipart([{ name: 'files', filename: name, data }]);
    const r = await fetch(`${base}/api/mods`, { method: 'POST', headers: { 'content-type': m.contentType }, body: new Uint8Array(m.body) });
    return (await r.json()) as { mods: ModSummary[]; rejected: { reason: string }[] };
  };
  const run = async (uploadIds: string[]): Promise<JobState> => {
    const { jobId } = (await (await post('/api/jobs', { uploadIds, provider: { id: 'mock' }, options: { targetLang: 'ko_kr', useMemory: false } })).json()) as { jobId: string };
    for (;;) {
      const s = (await (await fetch(`${base}/api/jobs/${jobId}`)).json()) as JobState;
      if (s.status !== 'running' && s.status !== 'queued') return s;
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it('registers the pack and its mods, merges both, and exports a resource pack plus the pack files', async () => {
    const up = await upload('demo.zip', makeJar(packFiles()));
    expect(up.rejected).toEqual([]);
    expect(up.mods.map((m) => m.name)).toEqual(['Demo Pack', 'ALPHA']);
    expect(up.mods[0]!.warnings!.join()).toContain('broken.jar');
    // the same jar dropped again from the mods folder is not counted twice
    const again = await upload('alpha-copy.jar', Buffer.from(packFiles()['overrides/mods/alpha.jar'] as Uint8Array));
    expect(again.mods[0]!.uploadId).toBe(up.mods[1]!.uploadId);

    const job = await run(up.mods.map((m) => m.uploadId).reverse());
    expect(job).toMatchObject({ status: 'completed', overlayFiles: 3 });
    const { items } = (await (await fetch(`${base}/api/jobs/${job.jobId}/entries?limit=1000`)).json()) as { items: Entry[] };
    const of = (key: string) => items.filter((i) => i.key === key).map((i) => `${i.source}>${i.target}:${i.status}`);
    expect(of('item.alpha.orb')).toEqual(['Cursed Orb>[KO] Cursed Orb:translated']); // renamed: the old translation no longer fits
    expect(of('item.alpha.rod')).toEqual(['Rod>막대:existing']); // same text: the mod's translation is kept
    expect(of('item.alpha.gem')).toEqual(['Gem>팩 보석:existing']);

    const pack = unzipSync(new Uint8Array(await (await post('/api/export/resource-pack', { jobId: job.jobId, mcVersion: '1.20.1' })).arrayBuffer()));
    expect(JSON.parse(strFromU8(pack['assets/alpha/lang/ko_kr.json']!))).toEqual({
      'item.alpha.gem': '팩 보석', 'item.alpha.rod': '막대', 'item.alpha.orb': '[KO] Cursed Orb', 'item.alpha.cog': '[KO] Cog',
    });
    expect(JSON.parse(strFromU8(pack['assets/kubejs/lang/ko_kr.json']!))).toEqual({ 'item.kubejs.coin': '[KO] Lucky Coin' });
    expect(Object.keys(pack).filter((p) => !p.startsWith('assets/'))).toEqual(expect.not.arrayContaining([expect.stringMatching(/kubejs|config|patchouli/)]));

    const res = await post('/api/export/overlay', { jobId: job.jobId });
    expect(res.headers.get('content-disposition')).toContain('MCT_Korean_Pack_modpack_files.zip');
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(['config/ftbquests/quests/chapters/one.snbt', 'kubejs/server_scripts/chat.js', 'patchouli_books/guide/ko_kr/entries/a.json']);
    expect(strFromU8(files['config/ftbquests/quests/chapters/one.snbt']!)).toBe('{ id: "01"\n title: "[KO] First Steps" }');
    expect(strFromU8(files['kubejs/server_scripts/chat.js']!)).toBe("PlayerEvents.loggedIn(e => { e.player.tell('[KO] Welcome to the pack!') })");
    expect(JSON.parse(strFromU8(files['patchouli_books/guide/ko_kr/entries/a.json']!))).toEqual({ name: '[KO] Basics', pages: [{ type: 'text', text: '[KO] Read this.' }] });
  });

  it('keeps files of several packs apart and handles duplicate text when translating again', async () => {
    const pack = (name: string, line: string) => makeJar({
      'manifest.json': JSON.stringify({ name, minecraft: { version: '1.20.1' }, files: [] }),
      'overrides\\kubejs\\client_scripts\\tooltips.js': `ItemEvents.tooltip(e => { e.add('a:b', '${line}'); e.add('a:c', 'Shared line') })`, // backslashes: Compress-Archive
    });
    const ids = [...(await upload('a.zip', pack('Pack: A', 'From pack one'))).mods, ...(await upload('b.zip', pack('Pack: A', 'From pack two'))).mods].map((m) => m.uploadId);
    let job = await run(ids);
    const overlay = async () => {
      const files = unzipSync(new Uint8Array(await (await post('/api/export/overlay', { jobId: job.jobId })).arrayBuffer()));
      return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v)]));
    };
    const files = await overlay();
    expect(Object.keys(files).sort()).toEqual(['Pack_ A (2)/kubejs/client_scripts/tooltips.js', 'Pack_ A/kubejs/client_scripts/tooltips.js']);
    expect(files['Pack_ A/kubejs/client_scripts/tooltips.js']).toContain('[KO] From pack one');
    expect(files['Pack_ A (2)/kubejs/client_scripts/tooltips.js']).toContain('[KO] From pack two');

    // edit one of two identical strings, then translate everything else again: the edit stays, the copy is filled in
    const all = async () => ((await (await fetch(`${base}/api/jobs/${job.jobId}/entries?limit=100`)).json()) as { items: Entry[] }).items;
    const first = (await all()).find((e) => e.source === 'Shared line')!;
    const edit = { uploadId: first.uploadId, file: first.file, key: first.key, target: '직접 고침' };
    expect((await fetch(`${base}/api/jobs/${job.jobId}/entries`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(edit) })).status).toBe(200);
    job = (await (await post(`/api/jobs/${job.jobId}/retranslate`, { filter: { status: ['translated'] } })).json()) as JobState;
    while (job.status === 'running') {
      await new Promise((r) => setTimeout(r, 20));
      job = (await (await fetch(`${base}/api/jobs/${job.jobId}`)).json()) as JobState;
    }
    expect((await all()).filter((e) => e.source === 'Shared line').map((e) => e.target).sort()).toEqual(['[KO] Shared line', '직접 고침']);
    expect(job.counts).toMatchObject({ pending: 0, failed: 0, human: 1, translated: 3 });
  });

  it('accepts a zipped folder with a Korean name', async () => {
    const up = await upload('모드팩 폴더.zip', makeJar({ '내 모드팩/kubejs/assets/a/lang/en_us.json': '{"a.b":"Text"}' }));
    expect(up.mods[0]).toMatchObject({ fileName: '모드팩 폴더.zip', name: '내 모드팩', totalEntries: 1 });
    expect((await fetch(`${base}/api/mods`, { method: 'DELETE' })).status).toBe(204);
    expect(await (await fetch(`${base}/api/mods`)).json()).toEqual([]);
  });

  it('answers 404 when there is nothing to copy into the pack folder', async () => {
    const up = await upload('solo.jar', jarOf('solo', { 'item.solo.a': 'Apple Pie' }));
    const job = await run([up.mods[0]!.uploadId]);
    expect(job.overlayFiles).toBe(0);
    expect((await post('/api/export/overlay', { jobId: job.jobId })).status).toBe(404);
  });
});
