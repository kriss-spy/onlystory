import { compileStory } from '../scripts/ba-story.mjs';
import { compileBaSceneSteps } from '../scripts/ba-scenes.mjs';
import { expect, test } from '@playwright/test';
import { emptyData } from '../src/model';

for (const variant of ['gl', 'jp', 'jp-zh'] as const) {
  const chinese = variant === 'jp-zh';
  const region = chinese ? 'jp' : variant;
  const isGlobal = region === 'gl';
  test(`an older ${isGlobal ? 'Global' : 'JP'} install gains ${chinese ? 'Simplified Chinese' : 'English'} after catalog hydration and resumes the same branch`, async ({
    page,
  }) => {
    // Seed a previous release's Japanese-only install before starting the app.
    await page.route('**/seed', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<html></html>' }),
    );
    await page.goto('/seed');
    const data = emptyData();
    Object.assign(data.preferences, {
      textSpeed: 0,
      autoSyncOnStartup: false,
      ...(isGlobal && { textLocale: 'ja' }),
      ...(chinese && { textLocale: 'zh-CN' }),
      layout: 'text',
    });
    const group = 990088,
      id = `ba-${region}-${group}`,
      contentUrl = `/private/${isGlobal ? 'ba-gl' : 'ba-live'}/${group}/chapter.json`,
      sceneUrl = contentUrl.replace('chapter', 'scene');
    const rows = [
      ['#na;Hello', 'こんにちは', 'Welcome, [USERNAME]!'],
      ['[s] OK', '[s] よし', '[s] Go ahead'],
      ['#na;Done', '終わり', 'Done'],
    ];
    const cachedSource = {
      GroupId: group,
      content: rows.map(([ScriptKr, TextJp, TextEn]) => ({
        ScriptKr,
        TextJp,
        ...(isGlobal ? { TextEn } : {}),
        SelectionGroup: 0,
        GroupId: group,
      })),
    };
    const cachedCharacters = { DataList: [] };
    const chapter = compileStory(cachedSource, cachedCharacters, {
      tolerant: true,
    });
    chapter.id = id;
    const scene = {
      version: 1,
      id,
      steps: compileBaSceneSteps(cachedSource, chapter),
      assets: {
        backgrounds: {},
        characters: {},
        music: {},
        sounds: {},
        voices: {},
        effects: {},
        emotions: {},
        transitions: {},
        files: [],
      },
    };
    const episode = {
      id,
      game: 'ba',
      story: 'Test',
      title: 'English',
      category: 'Event',
      collectionId: `ba-${region}-test`,
      order: 1,
      date: '',
      description: '',
      minutes: 1,
      origin: 'game',
      availability: 'remote',
      capabilities: [],
      nodes: [],
      assets: [contentUrl, sceneUrl],
      // Global needs to verify its own cached rows. JP has just synced the
      // translations, but its installed graph still predates the sync.
      textLocales: isGlobal ? ['ja'] : ['ja', 'en'],
      acquisition: 'ba-live-v1',
      entryNodeId: group + ':0',
      content: { url: contentUrl, sceneUrl, count: 3, format: 'ba-text-v1' },
    };
    const recipe = {
      kind: 'ba-live',
      region,
      episodeId: id,
      group,
      contentUrl,
      sceneUrl,
      cachedSource: isGlobal
        ? cachedSource
        : {
            ...cachedSource,
            englishText: rows.map(([, , text]) => text),
            ...(chinese && {
              chinese: {
                text: ['欢迎，[USERNAME]老师！', '[s]继续', '完成'],
                speakers: ['', '', ''],
              },
            }),
          },
      cachedCharacters,
      ...(!isGlobal && {
        englishVerified: true,
        englishCharacters: { DataList: [] },
      }),
    };
    data.installed[id] = true;
    data.installations = {
      [id]: {
        files: [contentUrl, sceneUrl],
        voices: ['ja', 'zh-CN'],
        baIntegrity: 'verified',
      },
    };
    await page.evaluate(
      async ({ data, episode, recipe, chapter, scene }) => {
        const { hydrateUserCatalog, upsertUserCatalog } =
          await import('/src/downloads/user-catalog.ts');
        await hydrateUserCatalog();
        const cache = await caches.open('onlystory.media.v1');
        await cache.put(recipe.contentUrl, Response.json(chapter));
        await cache.put(recipe.sceneUrl, Response.json(scene));
        await upsertUserCatalog({
          episodes: [episode],
          recipes: { [episode.id]: recipe },
        });
        localStorage.setItem('onlystory.v1', JSON.stringify(data));
      },
      { data, episode, recipe, chapter, scene },
    );
    await page.goto('/read/ba/' + id);
    const lang = page.getByRole('combobox', { name: 'Reading language' });
    if (chinese) {
      await expect(lang).toHaveValue('zh-CN');
      await expect(page.locator('.dialogue-window p')).toHaveText(
        '欢迎，玩家老师！',
      );
      await lang.selectOption('en');
    }
    if (isGlobal) await lang.selectOption('en');
    else await expect(lang).toHaveValue('en');
    const dialogue = page.locator('.dialogue-window p');
    await expect(dialogue).toHaveText('Welcome, Sensei!');
    const url = page.url();
    await lang.selectOption('ja');
    await expect(dialogue).toHaveText('こんにちは');
    await expect(page).toHaveURL(url);
    await lang.selectOption('en');
    await page.keyboard.press('Space');
    if (chinese) await lang.selectOption('zh-CN');
    await page
      .getByRole('button', { name: chinese ? '继续' : 'Go ahead', exact: true })
      .click();
    await expect(dialogue).toHaveText(chinese ? '完成' : 'Done');
    const branch = page.url();
    await page.reload();
    await expect(page).toHaveURL(branch);
    await expect(dialogue).toHaveText(chinese ? '完成' : 'Done');
    await expect(lang).toHaveValue(chinese ? 'zh-CN' : 'en');
  });
}
