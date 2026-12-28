// Verified against the original skeletons. These NPCs have no face tracks.
const portraits = new Set([
  'citizen_animal1_spr',
  'citizen_animal5_spr',
  'citizen_animal6_spr',
  'citizen_animal7_spr',
  'citizen_borot2_spr',
  'helmetdan_red1_spr',
  'np0086_spr',
  'np0132_spr',
  'yukata_streetghostes_mg_spr',
]);

export function resolveBaExpression(
  requested: string | undefined,
  animations: readonly string[],
  model?: string,
  previousFace?: string,
) {
  // An actor placement without the optional expression field changes only
  // position/visibility. Reconstruct the face already active on that actor.
  if (!requested) return { mode: 'unchanged' as const, animation: '' };
  const match = animations.find(
    (name) => name.toLowerCase() === requested.toLowerCase(),
  );
  if (match) return { mode: 'animation' as const, animation: match };
  const key = model?.toLowerCase();
  // Both Yoheki skeletons use the numbered tracks to toggle masks.
  // Setup shows mask_1. Playing 00 would explicitly remove both masks.
  if (
    requested === '01' &&
    (key === 'yoheki_normal1_spr' || key === 'yoheki_redwinter1_spr') &&
    animations.length === 4 &&
    ['00', '07', '08', 'Idle_01'].every((name) => animations.includes(name))
  )
    return { mode: 'neutral' as const, animation: '' };
  // Himari's S2 tracks add hologram_normal and hologram_screen. Overlay
  // the actual 00 face on that bank, since 01_normal differs from 00_default.
  if (key === 'ch0159_spr' && animations.includes('Eye_Close_S2_01')) {
    if (
      requested.toUpperCase() === 'S2_00' &&
      animations.includes('S2_01') &&
      animations.includes('00')
    )
      return { mode: 'layered' as const, base: 'S2_01', animation: '00' };
    // 90000095 repeats the active bank without a new face number.
    if (
      requested.toUpperCase() === 'S2' &&
      previousFace?.startsWith('S2_') &&
      animations.includes(previousFace)
    )
      return { mode: 'unchanged' as const, animation: '' };
  }
  // In 10012040 the unprefixed Wakamo cues stay masked. The masked
  // base supplies the mask slot and S2 supplies only the numbered face
  // and eyes. Playing S2 alone would accidentally unmask her.
  if (
    ((key === 'wakamo_spr' && (requested === '02' || requested === '99')) ||
      (key === 'ch0175_spr' && requested === '99')) &&
    animations.includes('00') &&
    animations.includes('01') &&
    animations.includes('Eye_Close_S2_01') &&
    animations.includes('S2_' + requested)
  )
    return {
      mode: 'layered' as const,
      base: '01',
      animation: 'S2_' + requested,
    };
  // Wakamo and Atsuko use a masked base pose. Their unmasked S2 bank
  // starts at S2_01, whose attachment timeline selects the skeleton's
  // setup face (01_normal). Using base 00 here would restore the mask.
  if (
    requested.toLowerCase() === 's2_00' &&
    model &&
    /^(wakamo|atsuko)_spr$/i.test(model) &&
    animations.includes('S2_01') &&
    animations.includes('00') &&
    animations.includes('01')
  )
    return { mode: 'neutral' as const, animation: 'S2_01' };
  // Some rows omit a leading zero or include one extra. Prefer an exact
  // skeleton name and never invent an animation or change expression banks.
  if (/^(?:\d|0\d\d)$/.test(requested)) {
    const padded = String(Number(requested)).padStart(2, '0');
    if (animations.includes(padded))
      return { mode: 'animation' as const, animation: padded };
  }
  // Static NPCs such as the animal citizens have just one pose. The
  // script reuses numbered character cues even for those portraits.
  if (
    /^\d{2,3}$/.test(requested) &&
    model &&
    portraits.has(model.toLowerCase()) &&
    animations.length === 1 &&
    (animations[0] === '00' || animations[0] === 'Idle_01')
  )
    return {
      mode: 'neutral' as const,
      animation: animations[0] === '00' ? '00' : '',
    };
  // Other actors with no expression bank use 00/01 for the setup pose.
  if (
    (requested === '00' || requested === '01') &&
    animations.length > 0 &&
    animations.every((name) =>
      ['00', '01', 'Idle_01', 'Eye_Close_01'].includes(name),
    ) &&
    animations.some(
      (name) => name === 'Idle_01' || name === '00' || name === '01',
    )
  )
    return {
      mode: 'neutral' as const,
      animation: animations.includes('00') ? '00' : '',
    };
  // The reference viewer leaves its previous face track unchanged when the
  // requested animation does not exist. Keep that distinction observable.
  return { mode: 'hold' as const, animation: '' };
}

// During import we have source rows instead of live actor state. Only use an
// immediately preceding placement in the same slot and branch for a bare bank.
export function previousBaBankFace(
  rows: readonly { ScriptKr: string; SelectionGroup?: number }[],
  index: number,
  slot: string,
  actor: string,
  requested?: string,
) {
  const previous = rows[index - 1];
  if (
    requested?.toUpperCase() !== 'S2' ||
    !previous ||
    previous.SelectionGroup !== rows[index].SelectionGroup
  )
    return;
  const [placement, ...commands] = previous.ScriptKr.split('\n');
  if (
    placement.startsWith(`${slot};${actor};`) &&
    commands.every((command) => command.startsWith('#wait;'))
  )
    return placement.split(';')[2];
}
