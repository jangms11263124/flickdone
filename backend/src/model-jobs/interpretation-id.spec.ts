import { AuthKeys } from '../auth/auth-crypto';
import { isInterpretationOf, signInterpretationId } from './interpretation-id';
import { generativeSchema } from './model-jobs.schema';

describe('해석 ID 서명 (S15P31D110-258)', () => {
  const keys = new AuthKeys('unit-test-secret-0123456789abcdef');
  const dragon = {
    mode: 'GENERATE' as const,
    promptEn: 'A cute baby dragon figurine sitting.',
  };
  const id = signInterpretationId(keys, 'int_A1b2C3d4E5', 'customer-1', dragon);

  it('같은 고객·같은 생성형 단계면 맞고, 64자 안에 든다', () => {
    expect(id).toMatch(/^int_A1b2C3d4E5\.[\w-]{43}$/);
    expect(isInterpretationOf(keys, id, 'customer-1', { ...dragon })).toBe(
      true,
    );
  });

  it.each([
    ['다른 고객', 'customer-2', dragon],
    ['promptEn 변경', 'customer-1', { ...dragon, promptEn: 'A gun.' }],
    ['모드 변경', 'customer-1', { ...dragon, mode: 'SHAPE_EDIT' as const }],
    ['대상 추가', 'customer-1', { ...dragon, subject: 'dragon' }],
    ['생성형 단계 없음', 'customer-1', null],
  ])('%s이면 거절', (_case, customerId, generative) => {
    expect(isInterpretationOf(keys, id, customerId, generative)).toBe(false);
  });

  it('서명이 없거나 바뀐 ID, 다른 키로 만든 ID는 거절', () => {
    const other = new AuthKeys('another-secret-0123456789abcdef!!');
    for (const forged of [
      'int_A1b2C3d4E5',
      'int_1',
      `${id}x`,
      id.replace('int_A1b2', 'int_Z9y8'),
      signInterpretationId(other, 'int_A1b2C3d4E5', 'customer-1', dragon),
    ])
      expect(isInterpretationOf(keys, forged, 'customer-1', dragon)).toBe(
        false,
      );
  });

  it('열린 면(openings)도 서명에 묶여 바꾸거나 빼면 거절 (311)', () => {
    const cup = { ...dragon, openings: ['TOP' as const] };
    const cupId = signInterpretationId(
      keys,
      'int_A1b2C3d4E5',
      'customer-1',
      cup,
    );
    expect(isInterpretationOf(keys, cupId, 'customer-1', { ...cup })).toBe(
      true,
    );
    for (const generative of [
      { ...dragon, openings: [] },
      { ...dragon, openings: ['TOP' as const, 'BOTTOM' as const] },
      dragon,
    ])
      expect(isInterpretationOf(keys, cupId, 'customer-1', generative)).toBe(
        false,
      );
  });
  it('고치는 쪽(editSide)도 서명에 묶여 바꾸거나 빼면 거절 (11/16)', () => {
    const tail = {
      mode: 'SHAPE_EDIT' as const,
      promptEn: 'Attach exactly one long cat tail to the rear trunk.',
      editSide: 'BACK' as const,
    };
    const tailId = signInterpretationId(
      keys,
      'int_A1b2C3d4E5',
      'customer-1',
      tail,
    );
    expect(isInterpretationOf(keys, tailId, 'customer-1', { ...tail })).toBe(
      true,
    );
    const withoutSide = { mode: tail.mode, promptEn: tail.promptEn };
    for (const generative of [
      { ...tail, editSide: 'FRONT' as const },
      withoutSide,
    ])
      expect(isInterpretationOf(keys, tailId, 'customer-1', generative)).toBe(
        false,
      );
  });
  it('편집 경로(editRoute)도 서명에 묶인다 (11/16, 51번)', () => {
    const dog = {
      mode: 'SHAPE_EDIT' as const,
      promptEn: 'Turn the cat figurine into a dog figurine in the same pose.',
      editRoute: 'REDRAW' as const,
    };
    const dogId = signInterpretationId(
      keys,
      'int_A1b2C3d4E5',
      'customer-1',
      dog,
    );
    expect(isInterpretationOf(keys, dogId, 'customer-1', { ...dog })).toBe(
      true,
    );
    expect(
      isInterpretationOf(keys, dogId, 'customer-1', {
        ...dog,
        editRoute: 'ALCHEMY' as const,
      }),
    ).toBe(false);
  });
  it('열린 면이 없는 이전 해석 ID는 그대로 맞는다 (311)', () =>
    expect(isInterpretationOf(keys, id, 'customer-1', dragon)).toBe(true));
});

describe('고치는 쪽(editSide) 계획 검증 (11/16)', () => {
  const edit = {
    mode: 'SHAPE_EDIT' as const,
    promptEn: 'Attach exactly one long cat tail to the rear trunk.',
  };
  it('형태 편집에서 네 방향만 받는다', () => {
    for (const editSide of ['FRONT', 'BACK', 'SIDE', 'TOP'])
      expect(generativeSchema.safeParse({ ...edit, editSide }).success).toBe(
        true,
      );
    expect(
      generativeSchema.safeParse({ ...edit, editSide: 'LEFT' }).success,
    ).toBe(false);
  });
  it('편집 경로는 두 가지만, 형태 편집에만', () => {
    expect(
      generativeSchema.safeParse({ ...edit, editRoute: 'REDRAW' }).success,
    ).toBe(true);
    expect(
      generativeSchema.safeParse({ ...edit, editRoute: 'TRELLIS' }).success,
    ).toBe(false);
    expect(
      generativeSchema.safeParse({
        ...edit,
        mode: 'GENERATE',
        editRoute: 'REDRAW',
      }).success,
    ).toBe(false);
  });
  it('새로 만들기에는 쓸 수 없다', () =>
    expect(
      generativeSchema.safeParse({ ...edit, mode: 'GENERATE', editSide: 'TOP' })
        .success,
    ).toBe(false));
});
