import { useEffect, useState } from 'react';
import type { StoryNode } from '../../model';

const changed = 'onlystory:ba-voices-changed';
const types = { wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg' };

export function baVoiceClips(files: File[]) {
  const clips = new Map<string, Blob>();
  for (const file of files) {
    const match = /^([1-9]\d*)_(0|[1-9]\d*)\.(wav|ogg|mp3)$/i.exec(file.name);
    if (
      !match ||
      !file.size ||
      !Number.isSafeInteger(+match[1]) ||
      !Number.isSafeInteger(+match[2])
    )
      return;
    const key = match[1] + ':' + match[2];
    if (clips.has(key)) return;
    const type = types[match[3].toLowerCase() as keyof typeof types];
    clips.set(key, file.slice(0, file.size, type));
  }
  return clips;
}

// Keep personal recordings separate from the game's verified download inventory.
// A whole selection commits together, including replacements of existing clips.
async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('onlystory.ba-voices', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('clips');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('clips', mode);
      tx.onabort = () => reject(tx.error);
      try {
        const request = run(tx.objectStore('clips'));
        tx.oncomplete = () => resolve(request.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export function countBaVoices() {
  return transaction('readonly', (store) => store.count());
}

export async function updateBaVoices(clips: Map<string, Blob> | 'clear') {
  const count = await transaction('readwrite', (store) => {
    if (clips === 'clear') store.clear();
    else for (const [key, clip] of clips) store.put(clip, key);
    return store.count();
  });
  window.dispatchEvent(new Event(changed));
  return count;
}

export function baVoiceKey(node: StoryNode) {
  if (
    !node.source ||
    node.voice ||
    node.kind !== 'text' ||
    node.scene.autoAdvance
  )
    return;
  return node.source.script + ':' + node.source.row;
}

// A pending lookup must hold auto-read, even when the previous line was silent.
export function useImportedBaVoice(key?: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    revision: number;
    url?: string;
  }>();
  useEffect(() => {
    if (!key) return;
    let active = true;
    let url: string | undefined;
    const refresh = () => setRevision((r) => r + 1);
    window.addEventListener(changed, refresh);
    void transaction<Blob | undefined>('readonly', (store) => store.get(key))
      .then((clip) => {
        if (!active) return;
        if (clip) url = URL.createObjectURL(clip);
        setResult({ key, revision, url });
      })
      .catch(() => {
        // Storage may be unavailable, e.g. in a private browser session.
        if (active) setResult({ key, revision });
      });
    return () => {
      active = false;
      window.removeEventListener(changed, refresh);
      if (url) URL.revokeObjectURL(url);
      setResult(undefined);
    };
  }, [key, revision]);
  const pending =
    !!key && (result?.key !== key || result.revision !== revision);
  return { pending, url: key && !pending ? result?.url : undefined };
}
