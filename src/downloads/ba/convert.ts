import type { FFmpeg } from '@ffmpeg/ffmpeg';

export interface MediaConversion {
  output: string;
  visualOnly?: boolean;
  catalogVisual?: boolean;
  kind: 'video' | 'concat-audio';
  inputs: { bytes: Uint8Array<ArrayBuffer>; name: string }[];
}

// One worker has one virtual filesystem. Serialize jobs across games as
// several GFL1 stories can download concurrently with an import.
let queue = Promise.resolve();
let browserConverter: FFmpeg | undefined;
export async function convertBaMedia(
  job: MediaConversion,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  // The desktop can convert a verified catalog movie without a pinned recipe.
  const liveMovie =
    job.kind === 'video' && /^\/private\/ba-(live|gl)\//.test(job.output);
  if (
    liveMovie &&
    (job.visualOnly || job.catalogVisual) &&
    window.onlystoryDesktop?.convertBaVisual
  ) {
    const result = await window.onlystoryDesktop.convertBaVisual(
      job.inputs[0].bytes,
    );
    signal.throwIfAborted();
    // Keep the local soundtrack in the renderer. Copy the verified desktop
    // video stream when muxing, avoiding a second full video transcode.
    if (job.catalogVisual && job.inputs.length === 2)
      return convertBrowserMedia(
        {
          ...job,
          inputs: [{ bytes: result, name: 'visual.mp4' }, job.inputs[1]],
        },
        signal,
        true,
      );
    return result;
  }
  if (!liveMovie && window.onlystoryDesktop?.convertMedia) {
    const result = await window.onlystoryDesktop.convertMedia(
      job.output,
      job.inputs.map((input) => input.bytes),
    );
    signal.throwIfAborted();
    return result;
  }
  return convertBrowserMedia(job, signal);
}

export function convertBrowserAudio(
  format: 'hca' | 'adx',
  bytes: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
) {
  return convertBrowserMedia(
    { kind: 'cri-audio', format, inputs: [{ bytes, name: 'input.' + format }] },
    signal,
  );
}

type BrowserJob =
  | MediaConversion
  | {
      kind: 'cri-audio';
      format: 'hca' | 'adx';
      inputs: MediaConversion['inputs'];
    };

function convertBrowserMedia(
  job: BrowserJob,
  signal: AbortSignal,
  copyVideo = false,
) {
  const result = queue.then(() => runBrowserJob(job, signal, copyVideo));
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

async function runBrowserJob(
  job: BrowserJob,
  signal: AbortSignal,
  copyVideo: boolean,
) {
  signal.throwIfAborted();
  if (
    typeof window !== 'undefined' &&
    window.onlystoryDesktop?.platform === 'android'
  ) {
    const { convertAndroidMedia } = await import('../android-media');
    return convertAndroidMedia(
      job.kind === 'cri-audio' ? job.format : job.kind,
      job.inputs,
      job.kind === 'video' && !!job.visualOnly,
      signal,
      job.kind === 'cri-audio' ? undefined : job.output,
    );
  }
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  const converter = (browserConverter ??= new FFmpeg());
  const abort = () => {
    converter.terminate();
    if (browserConverter === converter) browserConverter = undefined;
  };
  signal.addEventListener('abort', abort, { once: true });
  const names: string[] = [];
  const output = job.kind === 'video' ? 'result.mp4' : 'result.ogg';
  try {
    signal.throwIfAborted();
    if (!converter.loaded)
      await converter.load({
        classWorkerURL: '/vendor/ffmpeg/worker.js',
        coreURL: '/vendor/ffmpeg/ffmpeg-core.js',
        wasmURL: '/vendor/ffmpeg/ffmpeg-core.wasm',
      });
    for (const [index, input] of job.inputs.entries()) {
      const extension = /\.[a-z0-9]+$/i.exec(input.name)?.[0] ?? '.bin';
      const name = `input-${index}${extension}`;
      names.push(name);
      await converter.writeFile(name, input.bytes);
    }
    let args: string[];
    if (job.kind === 'video') {
      args = [
        '-i',
        names[0],
        ...(job.visualOnly
          ? ['-map', '0:v:0', '-an']
          : names.length > 1
            ? ['-i', names[1], '-map', '0:v:0', '-map', '1:a:0']
            : ['-map', '0:v:0', '-map', '0:a?']),
        '-c:v',
        ...(copyVideo
          ? ['copy']
          : [
              'libx264',
              '-preset',
              'veryfast',
              '-crf',
              '18',
              '-pix_fmt',
              'yuv420p',
            ]),
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        output,
      ];
    } else if (job.kind === 'cri-audio') {
      args = ['-i', names[0], '-c:a', 'libvorbis', '-q:a', '5', output];
    } else {
      await converter.writeFile(
        'concat.txt',
        names.map((name) => `file '${name}'`).join('\n'),
      );
      names.push('concat.txt');
      args = [
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        'concat.txt',
        '-c:a',
        'libvorbis',
        '-q:a',
        '5',
        output,
      ];
    }
    if ((await converter.exec(args)) !== 0)
      throw Error('Story media conversion failed. Retry the import.');
    const result = await converter.readFile(output);
    if (typeof result === 'string' || !result.length)
      throw Error('Story media conversion produced no data.');
    signal.throwIfAborted();
    return new Uint8Array(result);
  } finally {
    signal.removeEventListener('abort', abort);
    if (converter.loaded)
      await Promise.allSettled(
        [...names, output].map((name) => converter.deleteFile(name)),
      );
  }
}
