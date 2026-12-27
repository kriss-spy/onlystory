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
) {
  // An actor placement without the optional expression field changes only
  // position/visibility. Reconstruct the face already active on that actor.
  if (!requested) return { mode: 'unchanged' as const, animation: '' };
  const match = animations.find(
    (name) => name.toLowerCase() === requested.toLowerCase(),
  );
  if (match) return { mode: 'animation' as const, animation: match };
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
