// Refresh the Android mirror allowlist explicitly. Normal APK builds are offline.
// Git tree entries give us both lengths and blob IDs without fetching each script.
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const sekai = [
  'events.json',
  'eventStories.json',
  'unitStories.json',
  'eventStoryUnits.json',
  'character2ds.json',
];
const us = 'gf-data-tools/gf-data-us';
const repositories = new Map([
  ...['', '-cn', '-en', '-kr', '-tc'].map((region) => [
    'Sekai-World/sekai-master-db' + region + '-diff',
    sekai,
  ]),
  [
    us,
    [
      'version.json',
      'stc/story_playback.json',
      'stc/story_util.json',
      'asset/table/story_playback.txt',
      'asset/table/story_util.txt',
      'asset/avgtxt/profiles.txt',
      'resdata_no_hash.json',
    ],
  ],
  ['gf-data-tools/gf-data-ch', ['resdata_no_hash.json']],
]);

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error(url + ' returned ' + response.status);
  return response;
}

const output = [];
for (const [repo, required] of repositories) {
  const api = 'https://api.github.com/repos/' + repo;
  const { sha } = await (await get(api + '/commits/main')).json();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw Error('Missing commit for ' + repo);
  const { tree, truncated } = await (
    await get(api + '/git/trees/' + sha + '?recursive=1')
  ).json();
  if (truncated) throw Error('Incomplete GitHub tree for ' + repo);
  const files = tree.filter(
    ({ type, path, size, mode }) =>
      type === 'blob' &&
      mode === '100644' &&
      size > 0 &&
      (required.includes(path) ||
        (repo === us && /^asset\/avgtxt\/.+\.txt$/.test(path))),
  );
  for (const path of required) {
    if (!files.some((file) => file.path === path))
      throw Error('Missing ' + repo + '/' + path);
  }
  let version = '';
  if (repo === us) {
    const bytes = Buffer.from(
      await (
        await get(
          'https://raw.githubusercontent.com/' +
            repo +
            '/' +
            sha +
            '/version.json',
        )
      ).arrayBuffer(),
    );
    const id = createHash('sha1')
      .update('blob ' + bytes.length + '\0')
      .update(bytes)
      .digest('hex');
    if (id !== files.find((file) => file.path === 'version.json').sha)
      throw Error('Invalid GFL1 version file');
    version = JSON.parse(bytes).data_version;
    if (!/^[0-9a-f]{32}$/.test(version)) throw Error('Unknown GFL1 version');
  }
  output.push(['@', repo, sha, version].filter(Boolean).join('\t'));
  for (const file of files) {
    const path = file.path.split('/').map(encodeURIComponent).join('/');
    output.push([file.sha, file.size, path].join('\t'));
  }
  console.log(repo, sha, files.length);
}
await writeFile(
  new URL('./android-github-pins.tsv', import.meta.url),
  output.join('\n') + '\n',
);
