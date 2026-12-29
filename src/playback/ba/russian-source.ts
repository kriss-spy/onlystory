import type { StoryNode } from '../../model';

// Fingerprint the compiled Japanese passages, including their source indices,
// speakers and branch destinations. Works with older, text-only installs too.
export async function russianSourceHash(nodes: StoryNode[]) {
  const source = nodes.map((node) => [
    node.id,
    node.source?.row,
    node.speaker,
    node.text.ja,
    node.next,
    node.choices?.map((choice) => [choice.id, choice.label.ja, choice.next]),
  ]);
  const bytes = new TextEncoder().encode(JSON.stringify(source));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}
