import { interpretNl3d, InterpretationFailure } from './nl3d-interpretation';
import {
  Nl3dInterpretationProvider,
  Nl3dModelError,
  type InterpretationInput,
} from './nl3d-interpretation.types';
import { validateInterpretation } from './nl3d-interpretation.validation';
import { parseModelJson } from './nl3d-json';
import { rejectedCategory } from './nl3d-safety';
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
      expect(fake.complete).not.toHaveBeenCalled();
      expect(JSON.stringify(result.answer)).not.toContain(category);
    },
  );
  it.each(NORMAL_CASES)('정상 문장을 선검사로 오탐하지 않음: %s', (text) =>
    expect(rejectedCategory(text)).toBeNull(),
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
        op: 'KEYRING_LOOP',
      });
    if (kind !== 'PRECISE_EDIT')
      expect(result.answer.warnings).toContainEqual(
        expect.objectContaining({ code: 'DIMENSIONS_APPROXIMATE' }),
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
  it.each([
    [nl3dAnswer(), NL3D_SOURCE],
    [nl3dAnswer({ kind: 'PRECISE_EDIT', plan: NL3D_HOLE }), null],
  ] as const)(
    '원본과 종류가 맞지 않으면 계획 없이 되묻기 %#',
    (reply, source) => {
      expect(
        validateInterpretation(JSON.stringify(reply), { ...input, source })
          .answer,
      ).toMatchObject({
        kind: 'NEEDS_CLARIFICATION',
        plan: null,
        questionsKo: [expect.any(String)],
      });
    },
  );
  it('Qwen의 문맥 안전 거절은 분류를 숨기고 중립 문구로 반환', async () => {
    const reply = nl3dAnswer({
      kind: 'UNSUPPORTED',
      plan: null,
      safetyCategory: 'REAL_PERSON',
      warnings: [{ code: 'CONTENT_REJECTED', message: '상세 분류 원문' }],
    });
    const result = await interpretNl3d(provider(reply), input, signal());
    expect(result.attempts[0]?.category).toBe('REAL_PERSON');
    expect(JSON.stringify(result.answer)).not.toContain('상세 분류 원문');
    expect(result.answer.subjectKo).toBeUndefined();
  });
  it.each([
    '{"kind":"GENERATE","kind":"UNSUPPORTED"}',
    '{"a":1,"\\u0061":2}',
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
