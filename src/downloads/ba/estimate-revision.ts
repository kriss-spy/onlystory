import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { BaDownload } from '../ba-catalog.ts';

const utf8 = new TextEncoder();

// A short revision detects stale metadata, including substitutions with the
// same byte count. Download verification still uses the full recipe digest.
export function estimateRevision(
  entry: BaDownload,
  episode: { id: string; content?: { url: string; sceneUrl?: string } },
  sizes: readonly (number | null)[],
) {
  const metadata = JSON.stringify([
    episode.id,
    episode.content?.url,
    episode.content?.sceneUrl,
    entry.id,
    entry.group,
    entry.recipe,
    entry.sha256,
    entry.bytes,
    entry.downloadBytes,
    entry.inputs,
    entry.inputs.map((id) => sizes[id]),
  ]);
  return bytesToHex(sha256(utf8.encode(metadata)).subarray(0, 8));
}
