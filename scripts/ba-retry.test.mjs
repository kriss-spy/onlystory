import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryIds, localMediaBlocked } from './desktop-checks/ba-retry.mjs';
test('retries only failed completed stories once, prioritizing offline errors', () => {
  const entry = (id, passed) => ({ id, stage: 'cleaned', passed });
  assert.deepEqual(
    retryIds([
      entry('ba-jp-1', false),
      entry('ba-jp-1', false),
      entry('ba-gl-2', true),
      { id: 'ba-jp-3', stage: 'installed' },
      { id: 'ba-gl-4', stage: 'offline failed', error: 'timeout' },
      entry('ba-gl-4', false),
    ]),
    ['ba-gl-4', 'ba-jp-1'],
  );
  assert.throws(() => retryIds([entry('ba-jp-1', true)]));
});

test('distinguishes verifier media restrictions from actual download errors', () => {
  assert.ok(
    localMediaBlocked(
      'ba-jp-1 failed: No local media match for Theme_24_Intro.ogg',
    ),
  );
  assert.ok(localMediaBlocked('External soundtrack disabled'));
  assert.equal(localMediaBlocked('HTTP 404 Theme_24_Intro.ogg'), false);
  assert.equal(localMediaBlocked('Missing movie for 1:2'), false);
  assert.deepEqual(
    retryIds([
      { id: 'ba-jp-1', stage: 'cleaned', blocked: true, passed: false },
    ]),
    ['ba-jp-1'],
  );
});
