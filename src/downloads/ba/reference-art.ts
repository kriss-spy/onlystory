// Older JP recipes list these five community effect textures even when the
// script never uses UnderFire. Never relax checks on the game's own files.
const names = new Set([
  'FX_TEX_Smoke_17.png',
  'fire1.png',
  'fire2.png',
  'fire3.png',
  'HardRain.png',
]);
export function referenceInput(url: string) {
  const base =
    'https://yuuka.cdn.diyigemt.com/image/ba-all-data/effectTexture/';
  return url.startsWith(base) && names.has(url.slice(base.length));
}
export function referenceOutput(url: string) {
  const file =
    /^\/private\/ba-jp\/(?:shared|\d+)\/media\/effects\/underfire-reference\/([^/]+)$/.exec(
      url,
    );
  return !!file && names.has(file[1]);
}
