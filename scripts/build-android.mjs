import { nativeAssets, verifyAndroid } from './verify-android.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const release = process.argv.includes('--release');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const output = release ? 'release' : 'debug';
const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: 'inherit', ...options });
if (release) {
  if (
    !/^[1-9]\d*$/.test(process.env.ONLYSTORY_VERSION_CODE ?? '') ||
    Number(process.env.ONLYSTORY_VERSION_CODE) > 2100000000
  )
    throw Error(
      'Set ONLYSTORY_VERSION_CODE to an increasing positive Android version code.',
    );
  for (const key of [
    'ONLYSTORY_KEYSTORE',
    'ONLYSTORY_STORE_PASSWORD',
    'ONLYSTORY_KEY_ALIAS',
    'ONLYSTORY_KEY_PASSWORD',
  ])
    if (!process.env[key]) throw Error('Set ' + key + ' for a signed APK.');
}
run(process.execPath, ['scripts/setup-ci.mjs']);
run('npm', [
  'run',
  'build',
  '--',
  '--mode',
  'android',
  '--outDir',
  '.cache/android-dist',
]);
run('npx', ['cap', 'sync', 'android']);
const assets = 'android/app/src/main/assets/';
for (const [name, path] of Object.entries(nativeAssets))
  copyFileSync(path, assets + name);
const tasks = release
  ? [':app:assembleRelease']
  : [':app:assembleDebug', ':app:assembleDebugAndroidTest'];
run('./gradlew', tasks, { cwd: 'android' });
const apk = resolve(
  'android/app/build/outputs/apk/' + output + '/app-' + output + '.apk',
);
await verifyAndroid(apk);
// Emulator checks use Gradle's output directly. Never overwrite a retryable
// release artifact while iterating on the next candidate.
if (process.argv.includes('--candidate') && !release) process.exit(0);
mkdirSync('release', { recursive: true });
const destination =
  'release/Onlystory-' +
  version +
  '-android' +
  (release ? '' : '-debug') +
  '.apk';
copyFileSync(apk, destination);
writeFileSync(
  destination + '.sha256',
  createHash('sha256').update(readFileSync(apk)).digest('hex') +
    '  ' +
    destination.slice('release/'.length) +
    '\n',
);
console.log('Built ' + destination);
