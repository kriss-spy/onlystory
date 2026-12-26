// Run with Node 22.18+ from the repository root. To compare another revision:
// git show <revision>:src/model.ts > /tmp/model.ts
// node scripts/benchmark-replay.mjs /tmp/model.ts
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import audit from '../docs/ba-download-verification.json' with { type: 'json' };

const { restorePassage, resumeSave } = await import(
  pathToFileURL(process.argv[2] ?? 'src/model.ts')
);
const sizes = audit.compilation.chapters
  .map((c) => c.nodes)
  .sort((a, b) => a - b);
const percentile = (p) => sizes[Math.ceil(sizes.length * p) - 1];

// Use main-thread CPU time when available to isolate replay work on busy hosts.
function now() {
  if (!process.threadCpuUsage) return performance.now();
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}
console.log(
  process.version,
  process.threadCpuUsage ? 'thread CPU ms' : 'wall ms',
);

function medianMs(fn, expected) {
  let batch = 1;
  const samples = [];
  for (let i = 0; i < 12; i++) {
    let result;
    const start = now();
    for (let j = 0; j < batch; j++) result = fn();
    const elapsed = now() - start;
    assert.equal(result.frames.length, expected);
    if (i >= 3) samples.push(elapsed / batch);
    else batch = Math.max(1, Math.min(500, Math.ceil((8 * batch) / elapsed)));
  }
  return samples.sort((a, b) => a - b)[4].toFixed(4);
}

// Synthetic paths use catalog lengths, without importing private game assets.
for (const count of [
  percentile(0.5),
  percentile(0.95),
  300,
  percentile(1),
  1000,
  4000,
]) {
  const episode = {
    id: 'gfl2-1213',
    game: 'gfl2',
    nodes: Array.from({ length: count }, (_, i) => ({
      id: 'M22003:' + i,
      kind: i === count - 1 ? 'end' : 'text',
      next: i === count - 1 ? undefined : 'M22003:' + (i + 1),
    })),
  };
  const target = episode.nodes.at(-2).id;
  const restore = () => restorePassage(episode, target, null);
  const saved = JSON.parse(JSON.stringify(restore()));
  const resume = () => resumeSave(episode, saved);
  assert.equal(saved.frames.at(-1).node, target);
  assert.deepEqual(resume(), saved);
  console.log({
    count,
    restoreMs: medianMs(restore, count - 1),
    resumeMs: medianMs(resume, count - 1),
  });
}
