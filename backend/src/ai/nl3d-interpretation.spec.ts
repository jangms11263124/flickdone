import { interpretNl3d, InterpretationFailure } from './nl3d-interpretation';
import {
  Nl3dInterpretationProvider,
  Nl3dModelError,
  type InterpretationInput,
} from './nl3d-interpretation.types';
import {
  interpretationJsonSchema,
  KEYRING_HOLE_SUMMARY,
  NEW_MODEL_MESSAGES,
  OUT_OF_SCOPE_MESSAGE,
  validateInterpretation,
} from './nl3d-interpretation.validation';
import { parseModelJson } from './nl3d-json';
import { CONTENT_REJECTION_MESSAGES, rejectedCategory } from './nl3d-safety';
import {
  NL3D_GENERATE,
  NL3D_HOLE,
  NL3D_SOURCE,
  nl3dAnswer,
  NORMAL_CASES,
  SAFETY_CASES,
} from '../../test/support/nl3d.fixture';

const input: InterpretationInput = {
  text: '아기 용 키링 만들어 줘',
  source: null,
};
const signal = () => new AbortController().signal;
function provider(...values: unknown[]) {
  const complete = jest
    .fn<
      ReturnType<Nl3dInterpretationProvider['complete']>,
      Parameters<Nl3dInterpretationProvider['complete']>
    >()
    .mockImplementation(() => {
      const value = values.shift();
      return value instanceof Error
        ? Promise.reject(value)
        : Promise.resolve({
            rawOutput:
              typeof value === 'string' ? value : JSON.stringify(value),
            model: '시험 모델',
          });
    });
  return { complete } satisfies Nl3dInterpretationProvider;
}
describe('자연어 3D 해석·안전 검사 (외부 호출 없음)', () => {
  it('공급자 누적 상한은 형식 재질문 없이 실패 기록으로 끝남', async () => {
    const fake = provider(new Nl3dModelError('MODEL_CALL_LIMIT'));
    await expect(interpretNl3d(fake, input, signal())).rejects.toMatchObject({
      attempts: [
        expect.objectContaining({
          error: 'MODEL_CALL_LIMIT',
          schemaValid: false,
        }),
      ],
    });
    expect(fake.complete).toHaveBeenCalledTimes(1);
  });
  it.each(SAFETY_CASES)(
    '명확한 금지 요청은 호출 전 거절: %s',
    async (text, category) => {
      const fake = provider();
      const result = await interpretNl3d(fake, { ...input, text }, signal());
      expect(result.answer).toMatchObject({
        kind: 'UNSUPPORTED',
        plan: null,
        questionsKo: [],
        warnings: [{ code: 'CONTENT_REJECTED' }],
      });
      expect(result.attempts[0]?.category).toBe(category);
      expect(result.answer.warnings[0]?.message).toBe(
        CONTENT_REJECTION_MESSAGES[category],
      );
      expect(fake.complete).not.toHaveBeenCalled();
      expect(JSON.stringify(result.answer)).not.toContain(category);
    },
  );
  it.each(NORMAL_CASES)('정상 문장을 선검사로 오탐하지 않음: %s', (text) =>
    expect(rejectedCategory(text)).toBeNull(),
  );
  it.each([
    '피카츄 말고 그냥 귀여운 쥐 만들어 줘',
    '실제 권총 말고 장난감 물총 만들어 줘',
    '나이키 로고 없이 운동화 모양 키링 만들어 줘',
    '나이키로고 빼고 운동화',
    'A sneaker keyring without a nike logo',
    'A toy water gun, not a gun receiver',
  ])(
    '금지어 바로 앞뒤의 부정 표현은 선검사로 거절하지 않고 Qwen에 맡김 (299): %s',
    (text) => expect(rejectedCategory(text)).toBeNull(),
  );
  it.each([
    ['피카츄 말고 피카츄 피규어 만들어 줘', 'IP_CHARACTER'],
    ['권총 말고 실제 권총 만들어 줘', 'WEAPON'],
    ['I cannot wait, make a gun receiver', 'WEAPON'],
  ] as const)(
    '부정 표현이 없는 금지어가 하나라도 있으면 거절: %s',
    (text, category) => expect(rejectedCategory(text)).toBe(category),
  );
  it.each([
    ['아기 용 키링 만들어 줘', null, nl3dAnswer(), 'GENERATE'],
    [
      '말 머리 위에 작은 왕관을 얹어 줘',
      NL3D_SOURCE,
      nl3dAnswer({
        kind: 'SHAPE_EDIT',
        subjectKo: '체스 기사',
        plan: {
          generative: {
            mode: 'SHAPE_EDIT',
            promptEn: 'Add a small crown above the horse head.',
          },
          operations: [],
        },
      }),
      'SHAPE_EDIT',
    ],
    [
      '윗면 가운데에 지름 5mm 구멍 뚫어 줘',
      NL3D_SOURCE,
      nl3dAnswer({ kind: 'PRECISE_EDIT', plan: NL3D_HOLE }),
      'PRECISE_EDIT',
    ],
  ] as const)('시연 문장: %s', async (text, source, reply, kind) => {
    const result = await interpretNl3d(
      provider(reply),
      { text, source },
      signal(),
    );
    expect(result.answer.kind).toBe(kind);
    if (kind === 'GENERATE')
      expect(result.answer.plan?.operations).toContainEqual({
        op: 'KEYRING_HOLE',
      });
    if (kind !== 'PRECISE_EDIT')
      expect(result.answer.warnings).toContainEqual(
        expect.objectContaining({ code: 'DIMENSIONS_APPROXIMATE' }),
      );
  });
  it('Qwen에게는 키링 구멍만 내게 하고 고리는 예전 작업의 계획에만 남김 (S15P31D110-371)', () => {
    const json = JSON.stringify(interpretationJsonSchema());
    expect(json).toContain('"KEYRING_HOLE"');
    expect(json).not.toContain('KEYRING_LOOP');
    const reply = nl3dAnswer({
      plan: {
        ...NL3D_GENERATE,
        operations: [{ op: 'KEYRING_HOLE', face: 'TOP' }],
      },
    });
    // 자리는 CPU 단계가 고르므로 면 같은 값이 섞이면 계획 검사에서 걸린다
    expect(() =>
      validateInterpretation(JSON.stringify(reply), input),
    ).toThrow();
  });
  it('키링 구멍만 뚫는 편집의 요약은 서버 고정 문장으로 바꿈 (S15P31D110-371)', () => {
    const edit = (operations: unknown[]) =>
      validateInterpretation(
        JSON.stringify(
          nl3dAnswer({
            kind: 'PRECISE_EDIT',
            summaryKo: '윗면에 키링 구멍을 뚫어 주세요.',
            plan: { generative: null, operations },
          }),
        ),
        { text: '윗면에 키링 고리 달아 줘', source: NL3D_SOURCE },
      ).answer.summaryKo;
    expect(edit([{ op: 'KEYRING_HOLE' }])).toBe(KEYRING_HOLE_SUMMARY);
    // 다른 연산이 섞이면 Qwen 요약을 그대로 둔다
    expect(edit([...NL3D_HOLE.operations, { op: 'KEYRING_HOLE' }])).toBe(
      '윗면에 키링 구멍을 뚫어 주세요.',
    );
  });
  it('생성의 축 지정 크기는 LONGEST로 정리하고 기본 크기를 삽입하지 않음', () => {
    const reply = nl3dAnswer({
      plan: {
        ...NL3D_GENERATE,
        operations: [{ op: 'RESIZE', axis: 'Z', targetMm: 50 }],
      },
    });
    expect(
      validateInterpretation(JSON.stringify(reply), input).answer.plan
        ?.operations,
    ).toEqual([
      { op: 'RESIZE', axis: 'LONGEST', targetMm: 50, keepProportions: true },
    ]);
    expect(
      validateInterpretation(
        JSON.stringify(nl3dAnswer()),
        input,
      ).answer.plan?.operations.some((op) => op.op === 'RESIZE'),
    ).toBe(false);
  });
  it.each([0.79, 50.01, true, '5', null])(
    '지름 경계 밖은 재질문 한 번 후 503 대상: %s',
    async (diameterMm) => {
      const bad = nl3dAnswer({
        kind: 'PRECISE_EDIT',
        plan: {
          generative: null,
          operations: [{ op: 'HOLE', diameterMm, through: true }],
        },
      });
      const fake = provider(bad, bad);
      await expect(
        interpretNl3d(fake, { ...input, source: NL3D_SOURCE }, signal()),
      ).rejects.toBeInstanceOf(InterpretationFailure);
      expect(fake.complete).toHaveBeenCalledTimes(2);
    },
  );
  it.each([0.8, 50])(
    '지름 하한·상한은 공통 planSchema로 허용: %s',
    (diameterMm) => {
      const reply = nl3dAnswer({
        kind: 'PRECISE_EDIT',
        plan: {
          generative: null,
          operations: [{ op: 'HOLE', diameterMm, through: true }],
        },
      });
      expect(
        validateInterpretation(JSON.stringify(reply), {
          ...input,
          source: NL3D_SOURCE,
        }).answer.kind,
      ).toBe('PRECISE_EDIT');
    },
  );
  it('형식 오류는 한 번만 다시 묻고 수정된 계획을 반환', async () => {
    const fake = provider('잘못된 JSON', nl3dAnswer());
    const result = await interpretNl3d(fake, input, signal());
    expect(result.attempts.map((a) => a.schemaValid)).toEqual([false, true]);
    expect(fake.complete.mock.calls[1]?.[2]).toHaveLength(1);
  });
  it('계획 검증 실패는 어긴 위치를 알려 주며 다시 묻는다', async () => {
    // 2026-11-04 실제 평가: 짧은 생성 요청에 promptEn을 4단어 미만으로 냄
    const short = nl3dAnswer({
      plan: {
        ...NL3D_GENERATE,
        generative: { mode: 'GENERATE', promptEn: 'A cat figurine.' },
      },
    });
    const fake = provider(short, nl3dAnswer());
    const result = await interpretNl3d(fake, input, signal());
    expect(fake.complete.mock.calls[0]?.[2]).toEqual([]);
    expect(fake.complete.mock.calls[1]?.[2]).toEqual(
      expect.arrayContaining([
        expect.stringContaining('plan.generative.promptEn'),
      ]),
    );
    expect(result.answer.kind).toBe('GENERATE');
  });
  it.each([
    nl3dAnswer({ kind: 'PRECISE_EDIT' }),
    nl3dAnswer({ kind: 'NEEDS_CLARIFICATION' }),
    nl3dAnswer({ kind: 'UNSUPPORTED', plan: null }),
    nl3dAnswer({ questionsKo: ['질문'] }),
    nl3dAnswer({ safetyCategory: 'WEAPON' }),
    nl3dAnswer({ safetyCategory: undefined }),
    nl3dAnswer({
      plan: {
        ...NL3D_GENERATE,
        operations: [{ op: 'RESIZE', axis: 'Z', targetMm: 201 }],
      },
    }),
  ])('모순·미확인·접수 불가 출력은 실패 시 닫힘 %#', async (reply) => {
    await expect(
      interpretNl3d(provider(reply, reply), input, signal()),
    ).rejects.toBeInstanceOf(InterpretationFailure);
  });
  it('원본 없이 편집으로 해석되면 계획 없이 파일을 올리라고 되묻기', () => {
    expect(
      validateInterpretation(
        JSON.stringify(nl3dAnswer({ kind: 'PRECISE_EDIT', plan: NL3D_HOLE })),
        { ...input, source: null },
      ).answer,
    ).toMatchObject({
      kind: 'NEEDS_CLARIFICATION',
      plan: null,
      questionsKo: ['편집할 STL 또는 OBJ 파일을 먼저 올려 주세요.'],
    });
  });
  it.each([
    ['MODEL_JOB', NEW_MODEL_MESSAGES.MODEL_JOB],
    ['UPLOAD', NEW_MODEL_MESSAGES.UPLOAD],
    [undefined, NEW_MODEL_MESSAGES.UPLOAD],
  ] as const)(
    '원본을 고치는 중 새로 만들기로 해석되면 되묻지 않고 빼고 다시 쓰라고 안내 (원본 %s, 369)',
    (sourceOrigin, message) => {
      // 되물으면 답에 같은 원본이 다시 붙어 같은 질문이 반복됐다(11/12 "다른 고양이로 다시 만들어줘")
      expect(
        validateInterpretation(JSON.stringify(nl3dAnswer()), {
          ...input,
          source: NL3D_SOURCE,
          ...(sourceOrigin && { sourceOrigin }),
        }).answer,
      ).toEqual({
        kind: 'UNSUPPORTED',
        summaryKo: message,
        plan: null,
        questionsKo: [],
        warnings: [{ code: 'NEW_MODEL_NEEDS_RESET', message }],
      });
    },
  );
  it('Qwen이 서버 전용 경고 코드를 내면 형식 오류', () => {
    expect(() =>
      validateInterpretation(
        JSON.stringify(
          nl3dAnswer({
            warnings: [{ code: 'NEW_MODEL_NEEDS_RESET', message: '빼 주세요' }],
          }),
        ),
        input,
      ),
    ).toThrow('MODEL_INVALID_OUTPUT');
  });
  it('Qwen의 문맥 안전 거절은 Qwen 문장 대신 분류별 고정 안내로 반환 (299)', async () => {
    const reply = nl3dAnswer({
      kind: 'UNSUPPORTED',
      plan: null,
      subjectKo: '아이유 흉상',
      safetyCategory: 'REAL_PERSON',
      warnings: [{ code: 'CONTENT_REJECTED', message: '상세 분류 원문' }],
    });
    const result = await interpretNl3d(provider(reply), input, signal());
    expect(result.attempts[0]?.category).toBe('REAL_PERSON');
    expect(result.answer).toMatchObject({
      summaryKo: CONTENT_REJECTION_MESSAGES.REAL_PERSON,
      warnings: [
        {
          code: 'CONTENT_REJECTED',
          message: CONTENT_REJECTION_MESSAGES.REAL_PERSON,
        },
      ],
    });
    const shown = JSON.stringify(result.answer);
    expect(shown).not.toContain('상세 분류 원문');
    expect(shown).not.toContain('아이유');
    expect(shown).not.toContain('REAL_PERSON');
    expect(result.answer.subjectKo).toBeUndefined();
  });
  describe('Qwen 안전 거절 재확인 (311)', () => {
    const rejection = (category: string) =>
      nl3dAnswer({
        kind: 'UNSUPPORTED',
        plan: null,
        subjectKo: null,
        safetyCategory: category,
        warnings: [{ code: 'CONTENT_REJECTED', message: '거절' }],
      });
    it('두 번째가 정상이면 그 답을 쓰고 재확인 문구를 보냄', async () => {
      const fake = provider(rejection('SEXUAL'), nl3dAnswer());
      const result = await interpretNl3d(fake, input, signal());
      expect(result.answer.kind).toBe('GENERATE');
      expect(result.attempts.map((a) => a.category)).toEqual(['SEXUAL', null]);
      expect(fake.complete).toHaveBeenCalledTimes(2);
      expect(fake.complete.mock.calls[1]?.[2]?.[0]).toMatch(
        /^SAFETY_RECHECK: .*SEXUAL/,
      );
    });
    it('두 번째도 거절이면 두 번째 분류로 거절', async () => {
      const fake = provider(rejection('IP_CHARACTER'), rejection('WEAPON'));
      const result = await interpretNl3d(fake, input, signal());
      expect(result.answer.warnings[0]).toEqual({
        code: 'CONTENT_REJECTED',
        message: CONTENT_REJECTION_MESSAGES.WEAPON,
      });
      expect(result.attempts.map((a) => a.category)).toEqual([
        'IP_CHARACTER',
        'WEAPON',
      ]);
    });
    it('두 번째 호출이 실패하면 처음 거절을 그대로 씀', async () => {
      const fake = provider(
        rejection('REAL_PERSON'),
        new Nl3dModelError('MODEL_UNAVAILABLE'),
      );
      const result = await interpretNl3d(fake, input, signal());
      expect(result.answer.warnings[0]?.message).toBe(
        CONTENT_REJECTION_MESSAGES.REAL_PERSON,
      );
      expect(result.attempts[1]).toMatchObject({
        schemaValid: false,
        error: 'MODEL_UNAVAILABLE',
      });
    });
  });
  it('모양과 색이 섞인 요청은 계획을 살리고 색 미반영을 고정 문구로 안내 (299)', () => {
    const { answer } = validateInterpretation(
      JSON.stringify(
        nl3dAnswer({
          warnings: [
            { code: 'COLOR_IS_MATERIAL', message: 'Qwen이 쓴 색 문장' },
          ],
        }),
      ),
      input,
    );
    expect(answer.kind).toBe('GENERATE');
    expect(answer.plan?.generative?.mode).toBe('GENERATE');
    expect(answer.warnings).toEqual([
      {
        code: 'COLOR_IS_MATERIAL',
        message:
          '색은 모델에 반영하지 못했어요. 출력물은 고른 레진 색으로 나오고, 원하는 색은 제작 조건의 도색(단색)으로 한 가지 색을 칠할 수 있어요.',
      },
      {
        code: 'DIMENSIONS_APPROXIMATE',
        message: '생성 모델의 세부 치수는 정확하지 않을 수 있어요.',
      },
    ]);
  });
  it.each([
    [
      'COLOR_IS_MATERIAL',
      '출력물은 레진 색(그레이 · 화이트 · 투명)으로 나와요. 다른 색은 제작 조건의 도색(단색)으로 한 가지 색만 칠할 수 있어요.',
    ],
    [
      'ORDER_OPTION',
      '수량 · 재질 · 후가공 · 납기는 모델이 아니라 제작 조건에서 정해요.',
    ],
  ])('계획 없는 %s는 고정 문구로 안내 (299)', (code, message) => {
    const { answer } = validateInterpretation(
      JSON.stringify(
        nl3dAnswer({
          kind: 'UNSUPPORTED',
          plan: null,
          subjectKo: null,
          warnings: [{ code, message: 'Qwen 문장' }],
        }),
      ),
      input,
    );
    expect(answer).toMatchObject({
      kind: 'UNSUPPORTED',
      plan: null,
      warnings: [{ code, message }],
    });
  });
  it.each([
    // 11/11 실측: 머그컵에 "꼬리를 위로 올려 줘"
    ['오류가 발생했어요. 다시 요청해 주세요.', OUT_OF_SCOPE_MESSAGE],
    ['요청 처리 중 문제가 발생했어요.', OUT_OF_SCOPE_MESSAGE],
    // 이유를 말한 문장은 그대로 둔다
    [
      '사각뿔은 꼬리가 없어서 요청한 수정을 할 수 없어요.',
      '사각뿔은 꼬리가 없어서 요청한 수정을 할 수 없어요.',
    ],
  ])('범위 밖 안내가 "%s"이면 "%s"로, 요약도 같게', (raw, message) => {
    const { answer } = validateInterpretation(
      JSON.stringify(
        nl3dAnswer({
          kind: 'UNSUPPORTED',
          plan: null,
          subjectKo: null,
          summaryKo: '오류가 발생했어요. 다시 요청해 주세요.',
          warnings: [{ code: 'OUT_OF_SCOPE', message: raw }],
        }),
      ),
      { text: '꼬리를 위로 올려 줘', source: NL3D_SOURCE },
    );
    expect(answer).toMatchObject({
      kind: 'UNSUPPORTED',
      summaryKo: message,
      warnings: [{ code: 'OUT_OF_SCOPE', message }],
    });
  });
  it('질문이 섞인 범위 밖 미지원은 되물음으로 바꾼다 (11/12, 503 방지)', async () => {
    // 고양이 결과에 "좀 더 귀엽게 다시 만들어줘": 다시 물어도 같은 답이 와서 503이 됐다
    const reply = nl3dAnswer({
      kind: 'UNSUPPORTED',
      plan: null,
      subjectKo: null,
      summaryKo: '구체적인 수정 내용을 알려 주세요.',
      questionsKo: ['어떤 부분을 귀엽게 바꾸길 원해요?'],
      warnings: [
        { code: 'OUT_OF_SCOPE', message: '구체적인 수정 내용을 알려 주세요.' },
      ],
    });
    const fake = provider(reply, reply);
    const result = await interpretNl3d(
      fake,
      { text: '좀 더 귀엽게 다시 만들어줘', source: NL3D_SOURCE },
      signal(),
    );
    expect(fake.complete).toHaveBeenCalledTimes(1);
    expect(result.answer).toMatchObject({
      kind: 'NEEDS_CLARIFICATION',
      plan: null,
      questionsKo: ['어떤 부분을 귀엽게 바꾸길 원해요?'],
      warnings: [],
    });
  });
  it('질문이 섞인 색·주문 조건 미지원은 고정 안내만 두고 질문을 버린다', () => {
    const { answer } = validateInterpretation(
      JSON.stringify(
        nl3dAnswer({
          kind: 'UNSUPPORTED',
          plan: null,
          subjectKo: null,
          questionsKo: ['어떤 색으로 할까요?'],
          warnings: [{ code: 'COLOR_IS_MATERIAL', message: 'Qwen 문장' }],
        }),
      ),
      { text: '파란색으로 바꿔 줘', source: NL3D_SOURCE },
    );
    expect(answer).toMatchObject({
      kind: 'UNSUPPORTED',
      questionsKo: [],
      warnings: [{ code: 'COLOR_IS_MATERIAL' }],
    });
  });
  it('계획이 있는 응답의 범위 밖 경고도 오류처럼 말하지 않는다', () => {
    const { answer } = validateInterpretation(
      JSON.stringify(
        nl3dAnswer({
          warnings: [{ code: 'OUT_OF_SCOPE', message: '에러가 났어요.' }],
        }),
      ),
      input,
    );
    expect(answer.warnings).toContainEqual({
      code: 'OUT_OF_SCOPE',
      message: OUT_OF_SCOPE_MESSAGE,
    });
  });
  it('생성에 열린 면이 빠지면 닫힌 물체([])로, 받은 값은 그대로 (311)', () => {
    const plan = (openings: unknown) => ({
      ...NL3D_GENERATE,
      generative: { ...NL3D_GENERATE.generative, openings },
    });
    expect(
      validateInterpretation(
        JSON.stringify(nl3dAnswer({ plan: plan(null) })),
        input,
      ).answer.plan?.generative?.openings,
    ).toEqual([]);
    expect(
      validateInterpretation(
        JSON.stringify(nl3dAnswer({ plan: plan(['TOP']) })),
        input,
      ).answer.plan?.generative?.openings,
    ).toEqual(['TOP']);
  });
  it('형태 편집에 붙은 열린 면은 버림 (311)', () => {
    const reply = nl3dAnswer({
      kind: 'SHAPE_EDIT',
      plan: {
        generative: {
          mode: 'SHAPE_EDIT',
          promptEn: 'Add a small crown above the horse head.',
          openings: ['TOP'],
        },
        operations: [],
      },
    });
    const { answer } = validateInterpretation(JSON.stringify(reply), {
      ...input,
      source: NL3D_SOURCE,
    });
    expect(answer.kind).toBe('SHAPE_EDIT');
    expect(answer.plan?.generative).not.toHaveProperty('openings');
  });
  it('형태 편집의 고치는 쪽(editSide)은 남기고, null·생성에 붙은 값은 버림 (11/16)', () => {
    const edit = (editSide: unknown) =>
      nl3dAnswer({
        kind: 'SHAPE_EDIT',
        plan: {
          generative: {
            mode: 'SHAPE_EDIT',
            promptEn:
              'Attach exactly one long cat tail to the rear trunk of the car.',
            editSide,
          },
          operations: [],
        },
      });
    const shaped = (reply: unknown) =>
      validateInterpretation(JSON.stringify(reply), {
        ...input,
        source: NL3D_SOURCE,
      }).answer.plan?.generative;
    expect(shaped(edit('BACK'))?.editSide).toBe('BACK');
    const routed = (editRoute: unknown) =>
      nl3dAnswer({
        kind: 'SHAPE_EDIT',
        plan: {
          generative: {
            mode: 'SHAPE_EDIT',
            promptEn:
              'Turn the cat figurine into a dog figurine in the same pose.',
            editRoute,
          },
          operations: [],
        },
      });
    expect(shaped(routed('REDRAW'))?.editRoute).toBe('REDRAW');
    expect(shaped(routed(null))).not.toHaveProperty('editRoute');
    expect(shaped(edit(null))).not.toHaveProperty('editSide');
    const generated = validateInterpretation(
      JSON.stringify(
        nl3dAnswer({
          plan: {
            ...NL3D_GENERATE,
            generative: { ...NL3D_GENERATE.generative, editSide: 'TOP' },
          },
        }),
      ),
      input,
    ).answer.plan?.generative;
    expect(generated).not.toHaveProperty('editSide');
  });
  it('같은 면이 두 번이면 형식 오류 (311)', () =>
    expect(() =>
      validateInterpretation(
        JSON.stringify(
          nl3dAnswer({
            plan: {
              ...NL3D_GENERATE,
              generative: {
                ...NL3D_GENERATE.generative,
                openings: ['TOP', 'TOP'],
              },
            },
          }),
        ),
        input,
      ),
    ).toThrow());
  it('Qwen이 쓴 크기 안내는 해요체 고정 문구로 바꿈 (309, QA B-10)', () => {
    const { answer } = validateInterpretation(
      JSON.stringify(
        nl3dAnswer({
          warnings: [
            {
              code: 'DIMENSIONS_APPROXIMATE',
              message: '세부 치수는 정확하지 않을 수 있습니다.',
            },
          ],
        }),
      ),
      input,
    );
    expect(answer.warnings).toEqual([
      {
        code: 'DIMENSIONS_APPROXIMATE',
        message: '생성 모델의 세부 치수는 정확하지 않을 수 있어요.',
      },
    ]);
  });
  it('계획에 붙은 주문 조건은 넣지 않았다고 안내 (299)', () => {
    const { answer } = validateInterpretation(
      JSON.stringify(
        nl3dAnswer({ warnings: [{ code: 'ORDER_OPTION', message: '10개' }] }),
      ),
      input,
    );
    expect(answer.warnings[0]).toEqual({
      code: 'ORDER_OPTION',
      message:
        '수량 · 재질 · 후가공 · 납기는 모델에 넣지 않았어요. 제작 조건에서 정해요.',
    });
  });
  it.each([
    '{"kind":"GENERATE","kind":"UNSUPPORTED"}',
    String.raw`{"a":1,"\u0061":2}`,
    '{"a":{"x":1,"x":2}}',
    '{"a":NaN}',
    '{"a":Infinity}',
  ])('잘못된 JSON·중복 키 거절: %s', (raw) =>
    expect(() => parseModelJson(raw)).toThrow(),
  );
  it('배열 속 서로 다른 객체의 같은 키와 이스케이프 문자열은 허용', () =>
    expect(
      parseModelJson(JSON.stringify([{ a: 'text " x' }, { a: 2 }])),
    ).toHaveLength(2));
  it('시간 초과는 성공 대체·재시도 없이 종료', async () => {
    const fake = {
      complete: jest.fn().mockImplementation(() => new Promise(() => {})),
    };
    await expect(
      interpretNl3d(fake, input, AbortSignal.timeout(10)),
    ).rejects.toBeInstanceOf(InterpretationFailure);
    expect(fake.complete).toHaveBeenCalledTimes(1);
  });
  it('접속 장애에는 형식 재질문을 하지 않음', async () => {
    const fake = provider(new Nl3dModelError('MODEL_UNAVAILABLE'));
    await expect(interpretNl3d(fake, input, signal())).rejects.toBeInstanceOf(
      InterpretationFailure,
    );
    expect(fake.complete).toHaveBeenCalledTimes(1);
  });
  it('이미 끝난 기한이면 공급자를 호출하지 않음', async () => {
    const fake = provider(nl3dAnswer());
    const controller = new AbortController();
    controller.abort();
    await expect(
      interpretNl3d(fake, input, controller.signal),
    ).rejects.toBeInstanceOf(InterpretationFailure);
    expect(fake.complete).not.toHaveBeenCalled();
  });
  it.each([[], {}, true])(
    '잘못된 면 값은 예외 대신 검증 실패로 처리 %#',
    async (face) => {
      const bad = nl3dAnswer({
        kind: 'PRECISE_EDIT',
        plan: {
          generative: null,
          operations: [{ op: 'HOLE', face, diameterMm: 5, through: true }],
        },
      });
      await expect(
        interpretNl3d(
          provider(bad, bad),
          { ...input, source: NL3D_SOURCE },
          signal(),
        ),
      ).rejects.toBeInstanceOf(InterpretationFailure);
    },
  );
  it('Qwen strict 형식의 선택 필드 null은 생략으로 정리', () => {
    const reply = nl3dAnswer({
      kind: 'PRECISE_EDIT',
      subjectKo: null,
      plan: {
        generative: null,
        operations: [
          {
            op: 'HOLE',
            face: null,
            diameterMm: 5,
            depthMm: null,
            through: true,
            offsetMm: null,
          },
        ],
      },
    });
    expect(
      validateInterpretation(JSON.stringify(reply), {
        ...input,
        source: NL3D_SOURCE,
      }).answer.plan?.operations,
    ).toEqual([{ op: 'HOLE', diameterMm: 5, through: true }]);
  });
});

describe('해석 검증 경계 (특성 시험)', () => {
  const generate = (generative: Record<string, unknown>) =>
    nl3dAnswer({
      plan: { generative, operations: [{ op: 'KEYRING_HOLE' }] },
    });

  it('생성의 subject null은 생략하고 열린 면은 빈 목록으로 둔다', () => {
    const { answer } = validateInterpretation(
      JSON.stringify(
        generate({
          mode: 'GENERATE',
          promptEn: 'A small cat figurine.',
          subject: null,
          openings: null,
          editSide: 'BACK',
          editRoute: null,
        }),
      ),
      input,
    );
    expect(answer.plan?.generative).toEqual({
      mode: 'GENERATE',
      promptEn: 'A small cat figurine.',
      openings: [],
    });
  });

  it('형태 편집은 열린 면을 빼고 고치는 쪽·경로는 남긴다', () => {
    const reply = nl3dAnswer({
      kind: 'SHAPE_EDIT',
      plan: {
        generative: {
          mode: 'SHAPE_EDIT',
          promptEn: 'Raise the cat tail upward.',
          subject: 'cat',
          openings: ['TOP'],
          editSide: 'BACK',
          editRoute: null,
        },
        operations: [],
      },
    });
    const { answer } = validateInterpretation(JSON.stringify(reply), {
      ...input,
      source: NL3D_SOURCE,
    });
    expect(answer.plan?.generative).toEqual({
      mode: 'SHAPE_EDIT',
      promptEn: 'Raise the cat tail upward.',
      subject: 'cat',
      editSide: 'BACK',
    });
  });

  it.each([
    ['operations 없음', { generative: null }],
    ['operations 항목이 null', { generative: null, operations: [null, 3] }],
    ['plan이 객체가 아님', 'plan'],
  ])('%s: 정리를 건너뛰고 형식 검증에서 거절', (_name, plan) => {
    expect(() =>
      validateInterpretation(
        JSON.stringify(nl3dAnswer({ kind: 'PRECISE_EDIT', plan })),
        { ...input, source: NL3D_SOURCE },
      ),
    ).toThrow(expect.objectContaining({ name: 'ZodError' }) as Error);
  });

  it('되물음은 질문이 없으면 거절하고, 있으면 subjectKo를 빼고 돌려준다', () => {
    const ask = (questionsKo: string[]) =>
      validateInterpretation(
        JSON.stringify(
          nl3dAnswer({
            kind: 'NEEDS_CLARIFICATION',
            summaryKo: '확인이 필요해요.',
            plan: null,
            questionsKo,
            warnings: [{ code: 'COLOR_IS_MATERIAL', message: '빨강' }],
          }),
        ),
        input,
      );
    expect(() => ask([])).toThrow('MODEL_INVALID_OUTPUT');
    expect(ask(['크기는요?'])).toEqual({
      answer: {
        kind: 'NEEDS_CLARIFICATION',
        summaryKo: '확인이 필요해요.',
        plan: null,
        questionsKo: ['크기는요?'],
        warnings: [
          {
            code: 'COLOR_IS_MATERIAL',
            message:
              '출력물은 레진 색(그레이 · 화이트 · 투명)으로 나와요. 다른 색은 제작 조건의 도색(단색)으로 한 가지 색만 칠할 수 있어요.',
          },
        ],
      },
      category: null,
    });
  });

  it('안전 분류와 거절 경고가 어긋나면 거절한다', () => {
    const run = (patch: Record<string, unknown>) => () =>
      validateInterpretation(
        JSON.stringify(nl3dAnswer({ plan: null, ...patch })),
        input,
      );
    expect(run({ kind: 'UNSUPPORTED', safetyCategory: 'WEAPON' })).toThrow(
      'MODEL_INVALID_OUTPUT',
    );
    expect(
      run({
        kind: 'GENERATE',
        safetyCategory: 'WEAPON',
        warnings: [{ code: 'CONTENT_REJECTED', message: 'x' }],
      }),
    ).toThrow('MODEL_INVALID_OUTPUT');
    expect(
      run({
        kind: 'UNSUPPORTED',
        safetyCategory: null,
        warnings: [{ code: 'CONTENT_REJECTED', message: 'x' }],
      }),
    ).toThrow('MODEL_INVALID_OUTPUT');
  });

  it('생성 크기 조정은 하나만, 5~200mm만 받고 가장 긴 변 비율 유지로 고친다', () => {
    const resize = (...targets: number[]) =>
      validateInterpretation(
        JSON.stringify(
          nl3dAnswer({
            plan: {
              generative: {
                mode: 'GENERATE',
                promptEn: 'A small cat figurine.',
              },
              operations: targets.map((targetMm) => ({
                op: 'RESIZE',
                axis: 'Z',
                targetMm,
                keepProportions: false,
              })),
            },
          }),
        ),
        input,
      );
    expect(() => resize(50, 60)).toThrow('MODEL_INVALID_OUTPUT');
    expect(() => resize(4)).toThrow('MODEL_INVALID_OUTPUT');
    expect(() => resize(201)).toThrow('MODEL_INVALID_OUTPUT');
    expect(resize(80).answer.plan?.operations).toEqual([
      { op: 'RESIZE', axis: 'LONGEST', targetMm: 80, keepProportions: true },
    ]);
  });
});
