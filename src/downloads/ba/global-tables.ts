import type { BaSchema, BaSchemaType } from '../ba-config';

// Project just the media fields from the same GL 1.93 schema archive
// recorded in the bundled localization schema. Keep its pinned bytes intact.
function columns(fields: [string, number, string, boolean?][]): BaSchemaType {
  return {
    fields: fields.map(([name, index, type, is_vector = false]) => ({
      name,
      field: { index, cs_type: 'System.' + type, is_vector },
      annotation: name === 'BGType' ? 'ScenarioBGType' : type,
    })),
  };
}
export function globalMediaSchema(schema: BaSchema): BaSchema {
  return {
    ...schema,
    types: {
      ...schema.types,
      ScenarioBGNameExcel: columns([
        ['Name', 0, 'UInt32'],
        ['BGFileName', 2, 'String'],
        ['BGType', 3, 'Int32'],
        ['AnimationRoot', 4, 'String'],
        ['AnimationName', 5, 'String'],
        ['SpineScale', 6, 'Single'],
        ['SpineLocalPosX', 7, 'Int32'],
        ['SpineLocalPosY', 8, 'Int32'],
      ]),
      ScenarioTransitionExcel: columns([
        ['Name', 0, 'UInt32'],
        ['TransitionOut', 1, 'String'],
        ['TransitionOutDuration', 2, 'Int32'],
        ['TransitionOutResource', 3, 'String'],
        ['TransitionIn', 4, 'String'],
        ['TransitionInDuration', 5, 'Int32'],
        ['TransitionInResource', 6, 'String'],
      ]),
      BGMExcel: columns([
        ['Id', 0, 'Int32'],
        ['Nation', 1, 'Int32', true],
        ['Path', 2, 'String', true],
        ['Volume', 3, 'Single', true],
        ['LoopStartTime', 4, 'Single', true],
        ['LoopEndTime', 5, 'Single', true],
      ]),
    },
    enums: {
      ...schema.enums,
      ScenarioBGType: {
        metadata: { underlying_type: 'System.Int32' },
        members: { None: 0, Image: 1, BlurRT: 2, Spine: 3, Hide: 4 },
      },
    },
  };
}
export function globalTrack(row: Record<string, any>) {
  if (!Array.isArray(row.Path)) return row;
  const gl = row.Nation?.indexOf(3) ?? -1;
  const all = row.Nation?.indexOf(1) ?? -1;
  const i = gl >= 0 ? gl : all >= 0 ? all : 0;
  return {
    ...row,
    Path: row.Path[i],
    Volume: row.Volume?.[i],
    LoopStartTime: row.LoopStartTime?.[i],
    LoopEndTime: row.LoopEndTime?.[i],
  };
}
