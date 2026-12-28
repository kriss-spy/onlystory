// The same scene can start at different row offsets in JP and Global.
// Match complete malformed placements only within the confirmed story.
const replacements: Record<number, Record<string, string>> = {
  1004206: { '3;아츠코;S_01;…….': '3;아츠코;S2_01;…….' },
  1601503: {
    '3;아이리 밴드;077;우산도 없고, 편의점도 주변에는 딱히 안 보이고…….':
      '3;아이리 밴드;07;우산도 없고, 편의점도 주변에는 딱히 안 보이고…….',
  },
  1006106: { '#3;em;[반응].': '#3;em;[반응]' },
  1008003: { 'all;hide': '#all;hide' },
  1301202: { '6;퍼그 시민;01;우, 우왓?!': '5;퍼그 시민;01;우, 우왓?!' },
  10011030: { '5;마토코;03': '5;마코토;03' },
  10012040: { '3;퐁당퐁당헬멧단 A;00': '3;퐁당퐁당 헬멧단 A;00' },
  10018020: { '3;참새정 주인;00': '3;참새정 여주인;00' },
  10027090: { '1;모메지;04': '1;모미지;04' },
  10029060: { '1;히미키;04': '1;히비키;04' },
  10056050: { '1;사유라;06': '1;사유리;06' },
  1011505: { '5;뱁새 남자 아이;00': '5;길 잃은 뱁새 남자아이;00' },
  1012503: {
    '1;회화학과 학생B;03': '1;회화학과 학생 B;03',
    '2;회화학과 학생A;03': '2;회화학과 학생 A;03',
  },
  2002403: { '2;트리티티 학생 D;04': '2;트리니티 학생 D;04' },
  // A has exited. B follows with the same exit animation and pose.
  2404: { '3;불량 학생 3;06': '3;불량 학생 B;06' },
  70009010: { '2;와일드 헌트 학생 A;06': '2;와일드헌트 학생 A;06' },
  70012020: { '5;에키라 반짝부;17': '5;에리카 반짝부;17' },
  80000140: { '5;closeup': '#5;closeup' },
  80000141: {
    'wait;500': '#wait;500',
    '5;closeup': '#5;closeup',
    '3;closeup': '#3;closeup',
  },
  // The same unarmed actor occupies slot 3 with face 04 one row before.
  90002190: { '3;아리스 결전2;04': '3;아리스 결전 비무장;04' },
};

// Missing field separators in dialogue cues. Preserve all dialogue bytes.
const delimiters: Record<number, [string, string]> = {
  1004305: ['3;와카모 수영복ND;S2_11……!', '3;와카모 수영복ND;S2_11;……!'],
  10059030: ['4사요;07;', '4;사요;07;'],
  1014305: ['3;슌 수영복02;', '3;슌 수영복;02;'],
  2001005: ['1;노도카 온천ND;21그런데', '1;노도카 온천ND;21;그런데'],
  2300706: ['3;하나코;03……다시', '3;하나코;03;……다시'],
  90001170: ['3;케이;15무지를', '3;케이;15;무지를'],
};
export function actorCueCorrections(
  group: number,
  content: { ScriptKr: string; SelectionGroup?: number }[],
) {
  // Both clients advance directly from 46 to 48 (DFENukKU4Dw 1:37,
  // YkRVMSb8V1A 8:02). Inserting a separator adds an extra passage.
  if (group === 1011003) {
    const row = 47;
    const from = content[row]?.ScriptKr;
    if (
      from ===
        '3;세이아;012모처럼의 깜짝선물을 드릴 생각에, 저도 조금은 들떴었는데 말이에요.' &&
      content[row].SelectionGroup === 0 &&
      content[row - 1]?.ScriptKr.startsWith('3;세이아;99;') &&
      content[row + 1]?.ScriptKr.startsWith('3;세이아;04;')
    )
      return [
        {
          group,
          row,
          from,
          to: '',
          evidence: 'The client skips this malformed Seia dialogue row.',
        },
      ];
  }
  const cues = replacements[group];
  const delimiter = delimiters[group];
  if (!cues && !delimiter) return [];
  return content.flatMap(({ ScriptKr }, row) =>
    (ScriptKr ?? '').split('\n').flatMap((from) => {
      const to =
        cues && Object.hasOwn(cues, from)
          ? cues[from]
          : delimiter && from.startsWith(delimiter[0])
            ? from.replace(...delimiter)
            : undefined;
      if (!to) return [];
      const evidence = delimiter
        ? 'Restore a missing field separator in the actor cue.'
        : group === 1004206
          ? 'Restore the S2 prefix used throughout this scene.'
          : group === 1601503
            ? 'Remove the doubled digit in the repeated 07 pose.'
            : from.endsWith('].')
              ? 'Remove punctuation after the emotion cue.'
              : to.startsWith('#')
                ? 'Restore the missing command marker.'
                : 'Use the actor ID from the surrounding placements in this scene.';
      return [{ group, row, from, to, evidence }];
    }),
  );
}
