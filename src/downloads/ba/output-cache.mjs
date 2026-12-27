const receiptsName = 'onlystory.ba-output.v1';
const utf8Encoder = new TextEncoder();

export const sha256 = async (bytes) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');

function receiptDescriptor(recipe, output) {
  const ids = new Set([
    output.input,
    output.soundInput,
    ...(output.parts ?? []).map((p) => p.input),
  ]);
  const inputs = recipe.inputs
    .filter((i) => ids.has(i.id))
    .map((i) =>
      i.sha256
        ? { id: i.id, sha256: i.sha256 }
        : { id: i.id, url: i.url, bytes: i.bytes, crc: i.crc, md5: i.md5 },
    );
  return JSON.stringify({ output, inputs });
}

async function receiptKey(descriptor) {
  return (
    '/__onlystory/ba-output-v1/' +
    (await sha256(utf8Encoder.encode(descriptor)))
  );
}

export async function reusableOutput(recipe, output, options) {
  return verifyOutput(receiptDescriptor(recipe, output), output, options);
}

async function verifyOutput(
  descriptor,
  output,
  { receipts, media, verifyOnly = false } = {},
) {
  const receiptsCache = receipts ?? (await caches.open(receiptsName));
  const receipt = await receiptsCache.match(await receiptKey(descriptor));
  if (!receipt) return null;
  const expected = await receipt.json();
  const mediaCache = media ?? (await caches.open('onlystory.media.v1'));
  const response = await mediaCache.match(output.url);
  if (!response) return null;
  const bytes = verifyOnly
    ? await response.arrayBuffer()
    : await response.clone().arrayBuffer();
  if (
    bytes.byteLength !== expected.bytes ||
    (await sha256(bytes)) !== expected.sha256
  )
    return null;
  return {
    response: verifyOnly ? undefined : response,
    file: { url: output.url, ...expected },
  };
}

export async function recordOutput(recipe, output, file, receipts) {
  const cache = receipts ?? (await caches.open(receiptsName));
  await cache.put(
    await receiptKey(receiptDescriptor(recipe, output)),
    new Response(JSON.stringify({ sha256: file.sha256, bytes: file.bytes }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

async function mapBounded(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index], index);
      }
    }),
  );
  return results;
}

export async function inspectBaOutputs(recipe, alreadyReused = [], estimate) {
  const [receipts, media] = await Promise.all([
    caches.open(receiptsName),
    caches.open('onlystory.media.v1'),
  ]);
  const knownByUrl = new Map(alreadyReused.map((file) => [file.url, file]));
  const required = new Set([recipe.story, recipe.characters]);
  for (const model of recipe.models ?? [])
    for (const part of model.parts) required.add(part.input);
  const dbChecks = [];
  if (recipe.source || recipe.localization) {
    const { cachedDatabaseChapter } = await import('./source-cache.mjs');
    if (recipe.source)
      dbChecks.push(
        cachedDatabaseChapter(recipe.group, recipe.source).then((cached) => {
          if (!cached) required.add(recipe.source.input);
        }),
      );
    if (recipe.localization)
      dbChecks.push(
        cachedDatabaseChapter(recipe.group, recipe.localization).then(
          (cached) => {
            if (!cached) required.add(recipe.localization.input);
          },
        ),
      );
  }
  const checks = mapBounded(recipe.outputs, 16, (output) => {
    estimate?.signal.throwIfAborted();
    const known = knownByUrl.get(output.url);
    if (known) return known;
    const descriptor = receiptDescriptor(recipe, output);
    const previous = estimate?.checks.get(descriptor);
    if (previous) return previous;
    const check = verifyOutput(descriptor, output, {
      receipts,
      media,
      verifyOnly: true,
    }).then((result) => result?.file ?? null);
    // Keep only verification metadata. Oversized or excess descriptors still
    // get the same receipt and media checks, without retaining them.
    if (estimate && estimate.checks.size < 2048 && descriptor.length <= 1024)
      estimate.checks.set(descriptor, check);
    return check;
  });
  const [reusableList] = await Promise.all([checks, ...dbChecks]);
  const reusedFiles = [];
  for (let i = 0; i < recipe.outputs.length; i++) {
    const file = reusableList[i];
    if (file) {
      reusedFiles.push(file);
      continue;
    }
    const output = recipe.outputs[i];
    if (output.input != null) required.add(output.input);
    if (output.soundInput != null) required.add(output.soundInput);
    for (const part of output.parts ?? []) required.add(part.input);
  }
  return {
    requiredInputs: recipe.inputs.filter((i) => required.has(i.id)),
    reusedFiles,
  };
}

export async function requiredBaInputs(recipe, estimate) {
  return (await inspectBaOutputs(recipe, [], estimate)).requiredInputs;
}
