import { registerPlugin } from '@capacitor/core';

type MediaKind = 'video' | 'concat-audio' | 'adx' | 'hca';

interface AndroidMediaPlugin {
  begin(options: {
    kind: MediaKind;
    visualOnly: boolean;
    count: number;
    output?: string;
  }): Promise<{ token: string }>;
  append(options: {
    token: string;
    index: number;
    data: string;
  }): Promise<void>;
  convert(options: { token: string }): Promise<{ url: string; bytes: number }>;
  close(options: { token: string }): Promise<void>;
}

const media = registerPlugin<AndroidMediaPlugin>('OnlystoryMedia');
const chunkSize = 192 * 1024;

// The Capacitor bridge uses JSON. Bound each message to 256 KiB and read
// the result as a local binary response to avoid a second base64 copy.
function encode(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export async function convertAndroidMedia(
  kind: MediaKind,
  inputs: { bytes: Uint8Array }[],
  visualOnly: boolean,
  signal: AbortSignal,
  output?: string,
) {
  signal.throwIfAborted();
  const job = await media.begin({
    kind,
    count: inputs.length,
    visualOnly,
    output,
  });
  const abort = () => void media.close(job).catch(() => {});
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    for (const [index, { bytes }] of inputs.entries()) {
      for (let i = 0; i < bytes.length; i += chunkSize) {
        signal.throwIfAborted();
        await media.append({
          ...job,
          index,
          data: encode(bytes.subarray(i, i + chunkSize)),
        });
      }
    }
    signal.throwIfAborted();
    const output = await media.convert(job);
    const response = await fetch(output.url, { cache: 'no-store', signal });
    if (!response.ok) throw Error('Cannot read converted Android media.');
    const result = new Uint8Array(await response.arrayBuffer());
    if (!result.length || result.length !== output.bytes)
      throw Error('Incomplete Android media conversion.');
    return result;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    await media.close(job);
  }
}
