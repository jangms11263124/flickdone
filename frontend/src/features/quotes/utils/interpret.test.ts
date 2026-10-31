import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';
import {
  DUE_KEY,
  answerText,
  applyPlan,
  buildAsks,
  describeSuggestion,
  editedKeys,
  fieldKey,
  interpretErrorMessage,
  interpretNotice,
  listSuggestions,
} from './interpret';
import {
  FUTURE_DATE,
  catalog,
  draftQuote,
  interpretResult,
  materials,
} from './test-interpret';

const noState = {
  edited: new Set<string>(),
  materials,
  minDueDate: '2026-10-31',
};

describe('editedKeys', () => {
  it('보낸 값 중 지금 값과 다른 칸만 고친 칸으로 센다', () => {
    const [item] = draftQuote().items;
    expect(
      editedKeys(item, {
        materialCode: 'STD_WHITE',
        finishCodes: ['PAINTING'], // 재질을 바꿔도 그대로 남은 후처리
        layerHeightMm: 0.05,
      }),
    ).toEqual([fieldKey(1, 'materialCode')]);
    expect(editedKeys(item, { quantity: 3 })).toEqual(['item:1:quantity']);
  });
});

describe('listSuggestions', () => {
  const result = interpretResult({
    items: [
      {
        itemNo: 1,
        fields: { materialCode: 'STD_WHITE', quantity: 2, finishCodes: [] },
        evidence: { materialCode: { quote: '흰색' } },
      },
      { itemNo: 9, fields: { quantity: 3 }, evidence: {} }, // 그사이 뺀 품목
    ],
    common: {
      requestedDueDate: FUTURE_DATE,
      evidence: { requestedDueDate: { quote: '다음 주 금요일' } },
    },
  });

  it('지금 값과 다른 제안만 근거와 함께 보여 준다', () => {
    expect(listSuggestions(result, draftQuote(), noState)).toEqual([
      {
        key: 'item:1:materialCode',
        itemNo: 1,
        field: 'materialCode',
        value: 'STD_WHITE',
        evidence: '흰색',
        hold: null,
      },
      {
        key: 'item:1:finishCodes',
        itemNo: 1,
        field: 'finishCodes',
        value: [],
        evidence: undefined,
        hold: null,
      },
      {
        key: DUE_KEY,
        itemNo: null,
        field: 'requestedDueDate',
        value: FUTURE_DATE,
        evidence: '다음 주 금요일',
        hold: null,
      },
    ]);
  });

  it('고친 칸은 따로 적용하게 두고, 적용해 같아진 값 · 고를 수 없는 날짜는 뺀다', () => {
    const quote = draftQuote();
    quote.items[0].options.finishCodes = []; // 후처리 제안을 적용함
    const rows = listSuggestions(result, quote, {
      ...noState,
      edited: new Set(['item:1:materialCode']),
      minDueDate: '2100-01-01',
    });
    expect(rows.map((s) => [s.key, s.hold])).toEqual([
      ['item:1:materialCode', 'edited'],
    ]);
  });

  describe('재질에 맞지 않는 제안', () => {
    // 1번(스탠다드 그레이 · 도색 · 0.05mm)에 투명 · 투명 코팅을 제안
    const clear = interpretResult({
      items: [
        {
          itemNo: 1,
          fields: { materialCode: 'CLEAR', finishCodes: ['CLEAR_COAT'] },
          evidence: {},
        },
      ],
    });
    const holds = (edited: string[]) =>
      listSuggestions(clear, draftQuote(), {
        ...noState,
        edited: new Set(edited),
      }).map((s) => [s.field, s.hold]);

    it('제안 재질과 함께 적용하면 쓸 수 있다', () => {
      expect(holds([])).toEqual([
        ['materialCode', null],
        ['finishCodes', null],
      ]);
    });

    it('고객이 재질을 고쳤으면 지금 재질에 못 쓰는 후처리 제안은 적용하지 않는다 (기존 후처리를 지우지 않게)', () => {
      expect(holds(['item:1:materialCode'])).toEqual([
        ['materialCode', 'edited'],
        ['finishCodes', 'unusable'],
      ]);
    });

    it('고객이 고친 후처리가 빠지는 재질 제안은 한꺼번에 적용하지 않는다', () => {
      expect(holds(['item:1:finishCodes'])).toEqual([
        ['materialCode', 'dropsEdited'],
        ['finishCodes', 'unusable'],
      ]);
    });
  });
});

describe('applyPlan', () => {
  it('품목마다 요청 하나로 묶고, 바뀐 재질에서 못 쓰는 후처리 · 적층 두께는 뺀다', () => {
    const quote = draftQuote();
    const suggestions = listSuggestions(
      interpretResult({
        items: [
          { itemNo: 1, fields: { materialCode: 'TOUGH' }, evidence: {} },
          {
            itemNo: 2,
            fields: { quantity: 4, finishCodes: ['SANDING'] },
            evidence: {},
          },
        ],
        common: { requestedDueDate: FUTURE_DATE, evidence: {} },
      }),
      quote,
      noState,
    );
    expect(applyPlan(suggestions, quote, materials)).toEqual({
      items: [
        // 고강도는 도색 · 0.05mm를 못 쓴다
        {
          itemNo: 1,
          patch: {
            materialCode: 'TOUGH',
            finishCodes: [],
            layerHeightMm: null,
          },
        },
        { itemNo: 2, patch: { quantity: 4, finishCodes: ['SANDING'] } },
      ],
      dueDate: FUTURE_DATE,
    });
  });
});

describe('describeSuggestion', () => {
  it('재질 · 후처리는 이름으로, 고정밀 적층은 따로 보여 준다', () => {
    const row = { key: 'k', itemNo: 1, evidence: undefined, hold: null };
    expect(
      describeSuggestion(
        { ...row, field: 'materialCode', value: 'STD_WHITE' },
        catalog,
      ),
    ).toEqual({ label: '재질', value: '스탠다드 화이트' });
    expect(
      describeSuggestion(
        { ...row, field: 'finishCodes', value: ['SANDING', 'PAINTING'] },
        catalog,
      ).value,
    ).toBe('연마 · 도색');
    expect(
      describeSuggestion({ ...row, field: 'finishCodes', value: [] }, catalog)
        .value,
    ).toBe('기본 후처리만');
    expect(
      describeSuggestion({ ...row, field: 'layerHeightMm', value: 0.05 }, null)
        .value,
    ).toBe('고정밀 (0.05mm)');
  });
});

describe('buildAsks', () => {
  const result = interpretResult({
    missing: [
      { itemNo: 2, field: 'materialCode' },
      { itemNo: 2, field: 'quantity' },
    ],
    conflicts: [
      {
        field: 'requestedDueDate',
        message: '품목별 희망 납기가 다릅니다. 공통 납기를 선택해 주세요.',
        options: [FUTURE_DATE, '2099-11-13'],
        choices: [],
      },
      {
        itemNo: 1,
        field: 'options',
        message: '변경 후 재질·후공정·적층 높이 조합을 확인해 주세요.',
        options: ['고강도(Tough) 재질로 요청 후공정 유지'],
        choices: [
          {
            label: '고강도(Tough) 재질로 요청 후공정 유지',
            fields: { materialCode: 'TOUGH', finishCodes: ['SANDING'] },
          },
        ],
      },
    ],
    questions: [
      '2번 품목의 재질을 알려 주세요.',
      '2번 품목의 수량을 알려 주세요.',
      '품목별 희망 납기가 다릅니다. 공통 납기를 선택해 주세요.',
      '변경 후 재질·후공정·적층 높이 조합을 확인해 주세요.',
      '도색 색상을 알려 주세요.',
    ],
  });

  it('누락은 파일별로, 모순은 선택지로, 남은 질문은 그대로 묻고 서버의 누락 질문과 겹치지 않는다', () => {
    const asks = buildAsks(result, draftQuote(), materials, new Map());
    expect(asks.map((a) => [a.key, a.itemNo, a.message])).toEqual([
      ['conflict:1', 1, '변경 후 재질·후공정·적층 높이 조합을 확인해 주세요.'],
      ['missing:2:materialCode', 2, '재질을 골라주세요'],
      ['missing:2:quantity', 2, '수량을 적어주세요'],
      [
        'conflict:0',
        null,
        '품목별 희망 납기가 다릅니다. 공통 납기를 선택해 주세요.',
      ],
      ['question:4', null, '도색 색상을 알려 주세요.'],
    ]);
    const [options, material, , due] = asks;
    // 모순 선택지는 지금 옵션에 맞춰 보낸다 (고강도는 0.05mm 적층을 못 씀)
    expect(options.choices[0].patch).toEqual({
      materialCode: 'TOUGH',
      finishCodes: ['SANDING'],
      layerHeightMm: null,
    });
    expect(material.choices.map((c) => c.label)).toEqual([
      '스탠다드 그레이',
      '스탠다드 화이트',
      '고강도(Tough)',
      '투명',
    ]);
    expect(due.choices.map((c) => c.dueDate)).toEqual([
      FUTURE_DATE,
      '2099-11-13',
    ]);
    expect(asks.every((a) => a.answer === null)).toBe(true);
  });

  it('고른 선택지와 채운 칸이 답이 되고, 직접 쓴 답과 함께 보낸다', () => {
    const quote = draftQuote();
    quote.items[1].options.materialCode = 'STD_WHITE';
    quote.requestedDueDate = FUTURE_DATE;
    const asks = buildAsks(
      result,
      quote,
      materials,
      new Map([['conflict:0', FUTURE_DATE]]),
    );
    expect(asks.find((a) => a.key === 'conflict:0')?.choices[0].selected).toBe(
      true,
    );
    expect(answerText(asks, ' 도색은 검정이요 ')).toBe(
      [
        'lid.stl 재질: 스탠다드 화이트',
        `희망 수령일: ${FUTURE_DATE}`,
        '도색은 검정이요',
      ].join('\n'),
    );
    expect(answerText([], '  ')).toBe('');
  });

  it('고른 선택지가 저장되지 않았거나 그 뒤에 고쳤으면 답으로 치지 않는다', () => {
    const quote = draftQuote(); // 희망 수령일 · 1번 옵션이 고른 값과 다름
    const chosen = new Map([
      ['conflict:0', FUTURE_DATE],
      ['conflict:1', '고강도(Tough) 재질로 요청 후공정 유지'],
    ]);
    const asks = buildAsks(result, quote, materials, chosen);
    expect(asks.filter((a) => a.answer !== null)).toEqual([]);

    quote.items[0].options = {
      ...quote.items[0].options,
      materialCode: 'TOUGH',
      finishCodes: ['SANDING'],
      layerHeightMm: null,
    };
    expect(
      buildAsks(result, quote, materials, chosen).find(
        (a) => a.key === 'conflict:1',
      )?.answer,
    ).toBe('bracket.stl: 고강도(Tough) 재질로 요청 후공정 유지');
  });
});

describe('interpretNotice', () => {
  it('회차 한도면 운영자 확인을, 해석 실패 · 판 바뀜이면 직접 입력을 안내한다', () => {
    expect(
      interpretNotice(
        interpretResult({ roundLimitReached: true, manualInputRequired: true }),
      )?.body,
    ).toBe(
      '남은 칸은 직접 골라주세요. 견적을 받으면 운영자가 확인하고 알려드려요.',
    );
    expect(
      interpretNotice(
        interpretResult({ stale: true, manualInputRequired: true }),
      )?.title,
    ).toBe('해석하는 동안 조건이 바뀌었어요.');
    expect(
      interpretNotice(interpretResult({ manualInputRequired: true }))?.title,
    ).toBe('AI가 요청을 해석하지 못했어요.');
    expect(interpretNotice(interpretResult({ needsReview: true }))).toEqual({
      tone: 'info',
      title: '견적을 받으면 운영자가 한 번 더 확인해요.',
    });
    expect(interpretNotice(interpretResult())).toBeNull();
  });
});

describe('interpretErrorMessage', () => {
  const error = (status: number, code: string) =>
    new ApiError(status, code, code);

  it.each([
    [
      error(409, 'INTERPRET_IN_PROGRESS'),
      'AI가 아직 요청 글을 읽고 있어요. 잠시 후 다시 시도해주세요.',
    ],
    [error(429, 'RATE_LIMITED'), RATE_LIMITED_MESSAGE],
    [
      error(503, 'AI_POLICY_NOT_CONFIGURED'),
      '지금은 AI 제안을 쓸 수 없어요. 조건을 직접 골라주세요.',
    ],
    [
      error(0, NETWORK_ERROR),
      '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
    ],
    [
      error(500, 'INTERNAL_ERROR'),
      'AI 제안을 받지 못했어요. 잠시 후 다시 시도해주세요.',
    ],
    [new Error('x'), 'AI 제안을 받지 못했어요. 잠시 후 다시 시도해주세요.'],
  ])('%s → 고객 문구', (err, message) => {
    expect(interpretErrorMessage(err)).toBe(message);
  });
});
