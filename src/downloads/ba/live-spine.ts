import {
  AtlasAttachmentLoader,
  SkeletonBinary,
  TextureAtlas,
} from '@esotericsoftware/spine-webgl';
import { load, type Asset } from 'unity-asset-reader';
import { decodeImage } from 'unity-asset-reader-texture';
import type { LiveCharacterModel } from './live-characters';
import { encodePng } from './png.mjs';

// The lobby's internal files use a different number. Character names
// must match exactly to avoid substituting another actor.
export function spineAssetNames(model: string) {
  const key = model.toLowerCase();
  return key === 'ch9996_home' ? [key, 'ch0996_home'] : [key];
}

export function backgroundAnimation(
  model: string,
  requested: string,
  available: string[],
) {
  if (available.includes(requested)) return requested;
  if (requested === 'Idle_01') {
    if (/^CH0264_home$/i.test(model) && available.includes('Idle'))
      return 'Idle';
    if (/^SC200004_0[12]$/i.test(model) && available.includes('Idle_BG01'))
      return 'Idle_BG01';
  }
  throw Error('Missing background animation: ' + model + ' ' + requested);
}

// The catalog lists Unity members, not the texture pages referenced by an
// atlas. Resolve those inside the worker before publishing any model files.
export async function extractLiveSpine(
  plan: LiveCharacterModel,
  read: (part: LiveCharacterModel['parts'][number]) => Promise<Uint8Array>,
  initTexture: () => Promise<void>,
) {
  const keys = spineAssetNames(plan.model);
  const files = new Map<string, Uint8Array>();
  const textures = new Map<string, Asset<'Texture2D'>>();
  for (const part of plan.parts) {
    const env = load(await read(part));
    for (const asset of env.assets('TextAsset')) {
      const name = asset.name.toLowerCase();
      if (keys.some((key) => name === key + '.atlas' || name === key + '.skel'))
        files.set(name, asset.data.bytes);
    }
    for (const texture of env.assets('Texture2D')) {
      textures.set(texture.name.toLowerCase() + '.png', texture);
    }
  }
  const find = (suffix: string) =>
    keys.map((key) => files.get(key + suffix)).find(Boolean);
  const atlasBytes = find('.atlas');
  const skeleton = find('.skel');
  if (!atlasBytes || !skeleton)
    throw Error('Missing atlas or skeleton: ' + plan.model);
  // Spine reads from buffer offset zero. Give it the exact serialized view.
  const skeletonBytes = new Uint8Array(skeleton);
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
