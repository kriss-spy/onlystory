import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  inspectBaOutputs,
  recordOutput,
  reusableOutput,
  requiredBaInputs,
  sha256,
} from '../src/downloads/ba/output-cache.mjs';
import {
  cacheDatabasePart,
  cachedDatabaseChapter,
} from '../src/downloads/ba/source-cache.mjs';

function cachesFixture(onMatch) {
  const stores = new Map();
  globalThis.caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async put(key, value) {
          store.set(key, value.clone());
        },
        async match(key) {
          onMatch?.(key);
          return store.get(key)?.clone();
        },
      };
    },
  };
  return stores;
}

test('reuses only matching source/selector receipts and verified media bytes', async () => {
  cachesFixture();
  const recipe = {
    inputs: [{ id: 1, sha256: 'source-a' }],
    outputs: [
      { input: 1, url: '/asset.png', kind: 'texture', rgbaSha256: 'pixels-a' },
    ],
  };
  const bytes = new Uint8Array([1, 2, 3]),
    output = recipe.outputs[0];
  await (
    await caches.open('onlystory.media.v1')
  ).put(output.url, new Response(bytes));
  await recordOutput(recipe, output, {
    bytes: bytes.length,
    sha256: await sha256(bytes),
  });
  assert.ok(await reusableOutput(recipe, output));
  assert.deepEqual(await requiredBaInputs(recipe), []);
  assert.equal(
    await reusableOutput(
      { ...recipe, inputs: [{ id: 1, sha256: 'source-b' }] },
      output,
    ),
    null,
  );
  assert.equal(
    await reusableOutput(recipe, { ...output, rgbaSha256: 'pixels-b' }),
    null,
  );
  await (
    await caches.open('onlystory.media.v1')
  ).put(output.url, new Response(new Uint8Array([9, 9, 9])));
  assert.equal(await reusableOutput(recipe, output), null);
  assert.deepEqual(await requiredBaInputs(recipe), recipe.inputs);
});

test('BA estimates distinguish all contributing inputs and never supply install checks', async () => {
  const stores = cachesFixture();
  const output = {
    input: 1,
    soundInput: 2,
    parts: [{ input: 3 }],
    url: '/shared',
  };
  const recipe = {
    inputs: [
      { id: 1, sha256: 'source' },
      { id: 2, sha256: 'sound' },
      { id: 3, url: '/part', bytes: 10, crc: 123 },
    ],
    outputs: [output],
  };
  const estimate = { signal: new AbortController().signal, checks: new Map() };
  const bytes = new Uint8Array([1, 2, 3]);
  await (
    await caches.open('onlystory.media.v1')
  ).put(output.url, new Response(bytes));
  await recordOutput(recipe, output, {
    bytes: bytes.length,
    sha256: await sha256(bytes),
  });
  assert.deepEqual(await requiredBaInputs(recipe, estimate), []);
  for (const [index, change] of [
    [0, { sha256: 'other' }],
    [1, { sha256: 'dub' }],
    [2, { crc: 456 }],
  ]) {
    const changed = structuredClone(recipe);
    Object.assign(changed.inputs[index], change);
    assert.deepEqual(await requiredBaInputs(changed, estimate), changed.inputs);
  }
  stores.get('onlystory.media.v1').delete(output.url);
  assert.deepEqual(
    (await inspectBaOutputs(recipe)).requiredInputs,
    recipe.inputs,
  );
});

test('uses decoded database sources only with intact shared character table and per-group digest', async () => {
  const stores = cachesFixture(),
    source = { GroupId: 123, content: [] },
    names = { DataList: [] };
  await cacheDatabasePart(123, source);
  assert.equal(await cachedDatabaseChapter(123), null);
  await cacheDatabasePart('characters', names);
  assert.deepEqual(await cachedDatabaseChapter(123), { source, names });
  const store = stores.get('onlystory.ba-source.v1'),
    key = [...store.keys()].find((k) => k.endsWith('/123'));
  store.set(
    key,
    new Response('{"GroupId":999}', { headers: store.get(key).headers }),
  );
  assert.equal(await cachedDatabaseChapter(123), null);
});

test('keeps JP and global rows separate and requires a verified English source when its recipe advertises it', async () => {
  cachesFixture();
  const recipe = {
    group: 77,
    source: { input: 1 },
    localization: { input: 2, schema: 'gl-1.93' },
    inputs: [{ id: 1 }, { id: 2 }],
    outputs: [],
  };
  await cacheDatabasePart(77, { GroupId: 77, content: ['JP'] });
  await cacheDatabasePart('characters', { DataList: ['JP names'] });
  assert.equal(await cachedDatabaseChapter(77, recipe.localization), null);
  assert.deepEqual(await requiredBaInputs(recipe), [{ id: 2 }]);
  await cacheDatabasePart(
    77,
    { GroupId: 77, content: ['EN'] },
    recipe.localization,
  );
  await cacheDatabasePart(
    'characters',
    { DataList: ['EN names'] },
    recipe.localization,
  );
  assert.deepEqual((await cachedDatabaseChapter(77)).source.content, ['JP']);
  assert.deepEqual(
    (await cachedDatabaseChapter(77, recipe.localization)).source.content,
    ['EN'],
  );
  assert.deepEqual(await requiredBaInputs(recipe), []);
});

const newEstimate = (signal = new AbortController().signal) => ({
  signal,
  checks: new Map(),
});

const databaseRecipe = {
  group: 1,
  source: { input: 1 },
  inputs: [{ id: 1 }],
  outputs: [],
};

test('BA estimates share character checks by database and schema, but verify each group', async () => {
  const reads = [];
  const stores = cachesFixture((key) => reads.push(key));
  const estimate = newEstimate();
  const config = (databaseSha256, schemaSnapshot) => ({
    input: 1,
    schemaObject: { databaseSha256, schemaSnapshot },
  });
  const source = config('a', 'v1');
  const recipe = { ...databaseRecipe, source };
  await cacheDatabasePart('characters', { DataList: [] }, source);
  for (const group of [1, 2, 3])
    await cacheDatabasePart(group, { GroupId: group }, source);

  const store = stores.get('onlystory.ba-source.v1');
  const key = [...store.keys()].find((key) => key.endsWith('/3'));
  store.set(
    key,
    new Response('{"GroupId":9}', { headers: store.get(key).headers }),
  );
  const results = await Promise.all(
    [1, 2].map((group) => requiredBaInputs({ ...recipe, group }, estimate)),
  );
  assert.deepEqual(results, [[], []]);
  for (const group of [3, 4])
    assert.deepEqual(
      await requiredBaInputs({ ...recipe, group }, estimate),
      recipe.inputs,
    );
  assert.equal(reads.filter((key) => key.endsWith('/characters')).length, 1);
  assert.equal(reads.length, 5);

  for (const other of [config('a', 'v2'), config('b', 'v1')]) {
    await cacheDatabasePart(1, { GroupId: 1 }, other);
    assert.deepEqual(
      await requiredBaInputs({ ...recipe, source: other }, estimate),
      recipe.inputs,
    );
  }
  assert.equal(reads.filter((key) => key.endsWith('/characters')).length, 3);
});

test('BA estimates and installs recheck corrupt or replaced character tables independently', async () => {
  let reads = 0;
  const stores = cachesFixture((key) => {
    if (key.endsWith('/characters')) reads++;
  });
  const recipe = {
    ...databaseRecipe,
    localization: { input: 2, schema: 'gl-1.93' },
    inputs: [{ id: 1 }, { id: 2 }],
  };
  for (const config of [recipe.source, recipe.localization]) {
    await cacheDatabasePart(1, { GroupId: 1 }, config);
    await cacheDatabasePart('characters', { DataList: [1] }, config);
  }
  assert.deepEqual(await requiredBaInputs(recipe, newEstimate()), []);
  const store = stores.get('onlystory.ba-source.v1');
  const key = [...store.keys()].find((key) => key.endsWith('/characters'));
  store.set(
    key,
    new Response('{"DataList":[2]}', { headers: store.get(key).headers }),
  );
  assert.deepEqual((await inspectBaOutputs(recipe)).requiredInputs, [
    { id: 1 },
  ]);
  const estimate = newEstimate();
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await requiredBaInputs(recipe, estimate), [{ id: 1 }]);
  assert.equal(reads, 6);
  await cacheDatabasePart('characters', { DataList: [2] });
  assert.deepEqual(await requiredBaInputs(recipe, newEstimate()), []);
});

test('BA character checks honor cancellation, reject invalid JSON and allow a fresh estimate', async () => {
  const controller = new AbortController();
  const stores = cachesFixture((key) => {
    if (key.endsWith('/characters')) controller.abort();
  });
  await cacheDatabasePart(1, { GroupId: 1 });
  await cacheDatabasePart('characters', { DataList: [] });
  await assert.rejects(
    requiredBaInputs(databaseRecipe, newEstimate(controller.signal)),
    {
      name: 'AbortError',
    },
  );
  const store = stores.get('onlystory.ba-source.v1');
  const key = [...store.keys()].find((key) => key.endsWith('/characters'));
  const bytes = new TextEncoder().encode('{');
  store.set(
    key,
    new Response(bytes, {
      headers: { 'X-Onlystory-SHA256': await sha256(bytes) },
    }),
  );
  await assert.rejects(
    requiredBaInputs(databaseRecipe, newEstimate()),
    SyntaxError,
  );
  await cacheDatabasePart('characters', { DataList: [] });
  assert.deepEqual(await requiredBaInputs(databaseRecipe, newEstimate()), []);
});
