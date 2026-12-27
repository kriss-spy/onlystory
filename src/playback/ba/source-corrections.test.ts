import { expect, it } from 'vitest';
import { applyBaSourceCorrections } from './source-corrections';

it('preserves the new Nagisa expression while repairing the older malformed cue', () => {
  const apply = (cue: string) =>
    applyBaSourceCorrections({
      GroupId: 31020,
      content: Array.from({ length: 80 }, () => ({
        ScriptKr: '1;미카;01\n' + cue + '\n#1;h',
      })),
    }).content[79].ScriptKr;
  expect(apply('3;나기사:01')).toContain('3;나기사;01');
  expect(apply('3;나기사;03')).toContain('3;나기사;03');
  expect(() => apply('3;other;03')).toThrow('correction source changed');
});

it('repairs only malformed placements in the scoped scene and is idempotent', () => {
  const source = {
    GroupId: 80000141,
    content: [{ ScriptKr: '3;closeup\n#3;closeup\n5;closeup\n#na;3;closeup' }],
  };
  const repaired = applyBaSourceCorrections(source);
  expect(repaired.content[0].ScriptKr).toBe(
    '#3;closeup\n#3;closeup\n#5;closeup\n#na;3;closeup',
  );
  expect(applyBaSourceCorrections(repaired)).toBe(repaired);
  expect(applyBaSourceCorrections({ ...source, GroupId: 1 }).content).toBe(
    source.content,
  );
});
it('uses actor IDs from the same scene without changing the dialogue', () => {
  const original = {
    GroupId: 1012503,
    content: [{ ScriptKr: '1;회화학과 학생B;03\n2;회화학과 학생A;03' }],
  };
  expect(applyBaSourceCorrections(original).content[0].ScriptKr).toBe(
    '1;회화학과 학생 B;03\n2;회화학과 학생 A;03',
  );
  for (const offset of [77, 78]) {
    const content = Array.from({ length: offset }, () => ({ ScriptKr: '' }));
    content.push({ ScriptKr: '3;슌 수영복02;저, 선생님?' });
    expect(
      applyBaSourceCorrections({ GroupId: 1014305, content }).content[offset]
        .ScriptKr,
    ).toBe('3;슌 수영복;02;저, 선생님?');
  }
});

it('normalizes sound keys and malformed reaction markup without modifying the source', () => {
  const row = { ScriptKr: '#3;em;[반응].', Sound: ' ' };
  const { content } = applyBaSourceCorrections({
    GroupId: 1006106,
    content: [row],
  });
  expect(content[0]).toEqual({ ScriptKr: '#3;em;[반응]', Sound: '' });
  expect(row.Sound).toBe(' ');
});
it('repairs malformed face fields only in their recorded scenes', () => {
  for (const [GroupId, ScriptKr, expected] of [
    [1004206, '3;아츠코;S_01;…….', '3;아츠코;S2_01;…….'],
    [1004305, '3;와카모 수영복ND;S2_11……!', '3;와카모 수영복ND;S2_11;……!'],
  ] as const) {
    const content = [{ ScriptKr }];
    expect(
      applyBaSourceCorrections({ GroupId, content }).content[0].ScriptKr,
    ).toBe(expected);
    expect(applyBaSourceCorrections({ GroupId: 1, content }).content).toBe(
      content,
    );
  }
});
