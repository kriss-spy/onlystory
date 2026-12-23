import {
  AtlasAttachmentLoader,
  SkeletonBinary,
  TextureAtlas,
} from '@esotericsoftware/spine-webgl';
import { load, type Asset } from 'unity-asset-reader';
import { decodeImage } from 'unity-asset-reader-texture';
import type { LiveCharacterModel } from './live-characters';
import { encodePng } from './png.mjs';

// The catalog lists Unity members, not the texture pages referenced by an
// atlas. Resolve those inside the worker before publishing any model files.
export async function extractLiveSpine(
  plan: LiveCharacterModel,
  read: (part: LiveCharacterModel['parts'][number]) => Promise<Uint8Array>,
  initTexture: () => Promise<void>,
) {
  const key = plan.model.toLowerCase();
  let atlasBytes: Uint8Array | undefined;
  let skeletonBytes: Uint8Array | undefined;
  const textures = new Map<string, Asset<'Texture2D'>>();
  for (const part of plan.parts) {
    const env = load(await read(part));
    for (const asset of env.assets('TextAsset')) {
      const name = asset.name.toLowerCase();
      if (name === key + '.atlas') atlasBytes = asset.data.bytes;
      // Spine's binary reader starts at buffer offset zero. Unity returns
      // a view into a larger serialized file, so give it an exact buffer.
      if (name === key + '.skel')
        skeletonBytes = new Uint8Array(asset.data.bytes);
    }
    for (const texture of env.assets('Texture2D')) {
      textures.set(texture.name.toLowerCase() + '.png', texture);
    }
  }
  if (!atlasBytes || !skeletonBytes) throw Error('Missing atlas or skeleton');
  const atlas = new TextureAtlas(new TextDecoder().decode(atlasBytes));
  const data = new SkeletonBinary(
    new AtlasAttachmentLoader(atlas),
  ).readSkeletonData(skeletonBytes);
  if (!atlas.pages.length) throw Error('Empty atlas');
  const pages = [];
  for (const { name } of atlas.pages) {
    const texture = textures.get(name.toLowerCase());
    if (!texture || !/^[a-z0-9_-]+\.png$/i.test(name))
      throw Error('Missing or invalid texture page: ' + name);
    await initTexture();
    const { rgba, width, height } = await decodeImage(texture);
    pages.push({ name, bytes: await encodePng(rgba, width, height) });
  }
  return {
    atlasBytes,
    skeletonBytes,
    pages,
    expressionNames: data.animations.map((a) => a.name),
    skins: data.skins.map((s) => s.name),
  };
}
