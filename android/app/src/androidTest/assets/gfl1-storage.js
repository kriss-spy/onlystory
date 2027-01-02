// For a disposable AVD only. Drive the packaged importer with a tiny text-only
// story, interrupt just the final publication and verify the recovered program.
async function checkGfl1Storage(navigate, wait, button, alert) {
  const script = '1-99999-1';
  const id = 'gfl1-' + script;
  const path = '/private/gfl1/stories/' + script + '.json';
  const installed = () =>
    JSON.parse(localStorage.getItem('onlystory.v1') || '{}').installed?.[id];
  const bridge = window.onlystoryDesktop;
  const source = bridge.fetchAllowlisted;
  const cap = window.Capacitor;
  const native = cap.nativePromise;
  const files = {
    'version.json': { data_version: 'lab', ab_version: '42' },
    'stc/story_playback.json': [
      {
        id: 10,
        story_campaign_id: '1',
        name: 'story_playback-10',
        type: 1,
        order: 1,
      },
    ],
    'stc/story_util.json': [
      {
        id: 20,
        campaign: 1,
        title: 'story_util-2',
        start: script,
        story_playback_sub_id: 1,
      },
    ],
    'asset/table/story_playback.txt': 'story_playback-10,Test chapter\n',
    'asset/table/story_util.txt': 'story_util-2,Test opening\n',
    ['asset/avgtxt/' + script + '.txt']:
      '()||<BIN>0</BIN>:Test checkpoint.\n()||<BIN>1</BIN>:Recovered passage.\n',
    'asset/avgtxt/profiles.txt': 'black\nwhite\n',
    'resdata_no_hash.json': {
      resVison: '42',
      resUrl: 'https://gfus-cdn.sunborngame.com/android/',
      BaseAssetBundles: [],
      bytesData: [
        {
          fileName: 'unused.acb',
          resname: 'unused',
          sizeCompress: 8,
          fileHashs: ['a'.repeat(40)],
        },
      ],
    },
  };
  let interrupted = false;
  let catalogRead = false;
  try {
    bridge.fetchAllowlisted = async (url, options) => {
      const name = url.split('/gf-data-us/main/')[1];
      if (!Object.hasOwn(files, name)) return source(url, options);
      const file = files[name];
      const bytes = new TextEncoder().encode(
        typeof file === 'string' ? file : JSON.stringify(file),
      );
      await options.validate(bytes, false);
      if (name === 'stc/story_util.json') catalogRead = true;
      return { bytes, status: 200, contentType: 'text/plain' };
    };
    navigate('/downloads/storage');
    const settings = '[aria-labelledby=live-discovery-heading]';
    const sync = await wait('find GFL1 sync', () =>
      [...document.querySelectorAll(settings + ' button')].find(
        (b) => b.textContent.trim() === 'Sync GFL1' && !b.disabled,
      ),
    );
    sync.click();
    await wait(
      'sync test GFL1 catalog',
      () =>
        catalogRead &&
        !sync.disabled &&
        !document.querySelector(settings + ' .sync-spin'),
    );
    navigate('/downloads/' + id);
    const download = await wait('open test GFL1 chapter', button);
    cap.nativePromise = async (plugin, method, options) => {
      if (
        plugin === 'Onlystory' &&
        method === 'putMedia' &&
        options.key.endsWith(path) &&
        options.append &&
        options.complete &&
        !interrupted
      ) {
        // Discard just this fixture's temporary file. The real native publish
        // call must then reject the missing first chunk.
        await native(plugin, 'removeMedia', { key: options.key });
        interrupted = true;
      }
      return native(plugin, method, options);
    };
    download.click();
    const retry = await wait(
      'interrupt final GFL1 write',
      () => alert() && button()?.innerText.includes('Retry') && button(),
    );
    if (!interrupted || alert().includes('VPN')) throw Error(alert());
    if (installed() || (await bridge.mediaCache.match(path)))
      throw Error('Incomplete GFL1 program became visible');
    retry.click();
    await wait('retry GFL1 installation', installed);
    const stored = await bridge.mediaCache.match(path);
    if (
      !stored ||
      !JSON.stringify(await stored.json()).includes('Recovered passage.')
    )
      throw Error('GFL1 program missing after retry');
    const read = await wait('open recovered GFL1 story', () =>
      document.querySelector('.acquisition-card a.primary-button'),
    );
    read.click();
    const dialogue = () =>
      document.querySelector('.dialogue-window:not([hidden]) p')?.textContent;
    await wait('render GFL1 opening', () =>
      dialogue()?.includes('Test checkpoint.'),
    );
    await wait('advance recovered GFL1 story', () => {
      if (dialogue()?.includes('Recovered passage.')) return true;
      if (dialogue()?.includes('Test checkpoint.'))
        document.querySelector('.advance-button:not(:disabled)')?.click();
    });
  } finally {
    bridge.fetchAllowlisted = source;
    cap.nativePromise = native;
  }
}
