import { describe, expect, it } from 'vitest';
import type { Policy } from '@/features/masters/api/masters-api';
import { samplePolicy } from '@/features/masters/test/sample-policy';
import {
  manualDeletedItem,
  pricedItem,
  unpricedItem,
} from '../components/review-queue.fixtures';
import type { ReviewTaskDetail } from '../types';
import {
  adjustItemKind,
  buildAdjustRequest,
  changeMaterial,
  changedFields,
  initialAdjustForm,
  selectableFinishes,
  selectableLayerHeights,
  validateAdjust,
  type AdjustFormInput,
} from './adjust-form';

type Item = ReviewTaskDetail['items'][number];

/** 정책: 스탠다드 그레이(0.05·0.1, 연마) + 터프(0.1만, 후공정 없음). 기본 후처리는 필수 */
const policy: Policy = {
  ...samplePolicy,
  materials: [
    samplePolicy.materials[0],
    {
      ...samplePolicy.materials[0],
      code: 'TOUGH',
      name: '터프',
      secPerLayer: { '0.10': 9 },
      finishesAllowed: ['BASIC'],
    },
    samplePolicy.materials[1],
  ],
};

/** 계산한 품목 (엔진 단가) */
const computed = (patch: Partial<Item> = {}): Item =>
  pricedItem({
    options: {
      materialCode: 'STD_GREY',
      layerHeightMm: 0.05,
      quantity: 10,
      finishCodes: ['BASIC', 'POLISH'],
      orientation: 'X_UP',
    },
    requestedFinishText: null,
    ...patch,
  });

/** 상세 reasons: 분석 실패는 품목 2뿐이다 (richDetail과 같다) */
const reasons: ReviewTaskDetail['reasons'] = [
  { code: 'ANALYSIS_FAILED', itemNo: 2 },
];
const kindOf = (item: Item) => adjustItemKind(item, reasons);
const initialOf = (item: Item) => initialAdjustForm(item, policy, kindOf(item));

function inputFor(item: Item, patch: Partial<AdjustFormInput['form']> = {}) {
  const initial = initialOf(item);
  return {
    itemNo: item.itemNo,
    form: { ...initial, ...patch },
    initial,
    kind: kindOf(item),
  } satisfies AdjustFormInput;
}

describe('정책 기준 선택지', () => {
  it('레이어 두께는 재질이 지원하는 두께와 기본 장비 두께의 교집합이다', () => {
    expect(selectableLayerHeights(policy, 'STD_GREY')).toEqual([0.05, 0.1]);
    expect(selectableLayerHeights(policy, 'TOUGH')).toEqual([0.1]);
  });

  it('재질이나 기본 장비를 찾을 수 없으면 두께를 고를 수 없다', () => {
    expect(selectableLayerHeights(policy, 'NONE')).toEqual([]);
    expect(
      selectableLayerHeights(
        {
          ...policy,
          settings: {
            ...policy.settings,
            PRICING: { ...policy.settings.PRICING, default_machine_code: 'X' },
          },
        },
        'STD_GREY',
      ),
    ).toEqual([]);
  });

  it('후공정은 재질이 허용하고 활성이며 필수가 아닌 것만 고를 수 있다', () => {
    expect(selectableFinishes(policy, 'STD_GREY').map((f) => f.code)).toEqual([
      'POLISH',
    ]);
    // 도색은 비활성, 기본 후처리는 필수(가격 엔진이 자동으로 넣음)
    expect(selectableFinishes(policy, 'TOUGH')).toEqual([]);
    expect(selectableFinishes(policy, 'NONE')).toEqual([]);
  });
});

describe('초기 입력', () => {
  it('엔진이 계산한 품목은 단가를 비워 두고 필수 후공정은 입력에서 뺀다', () => {
    const form = initialOf(computed());
    expect(form).toEqual({
      materialCode: 'STD_GREY',
      quantity: '10',
      finishCodes: ['POLISH'],
      layerHeightMm: '0.05',
      unitPrice: '',
      leadTimeBusinessDays: '6',
      orientation: 'X_UP',
    });
  });

  it('수동 단가 품목은 지금 단가를 채워 두어 다시 보낼 수 있게 한다', () => {
    const item = computed({ pricingSource: 'MANUAL' });
    expect(initialOf(item).unitPrice).toBe('13268');
    expect(kindOf(item)).toMatchObject({ manualPrice: true });
  });

  it('계산하지 못한 품목은 있는 값만 채우고 나머지는 비운다', () => {
    const form = initialOf(unpricedItem());
    expect(form).toMatchObject({
      materialCode: '',
      quantity: '',
      unitPrice: '',
      leadTimeBusinessDays: '',
      orientation: '',
    });
    expect(kindOf(unpricedItem())).toMatchObject({
      manual: true,
      needsOptions: true,
    });
  });

  it('계산하지 못했어도 분석 결과로 계산할 수 있는 품목(요청 원문)은 직접 입력 필요가 아니다', () => {
    // 분석 성공 + 고객이 재질을 글로 요청: calcStatus는 NOT_COMPUTED지만 reasons에 ANALYSIS_FAILED가 없다
    const item = unpricedItem({
      analysis: { status: 'SUCCEEDED', failureReason: null, error: null },
    });
    expect(item.calcStatus).toBe('NOT_COMPUTED');
    expect(
      adjustItemKind(item, [{ code: 'UNKNOWN_MATERIAL_OR_FINISH', itemNo: 2 }]),
    ).toEqual({ manual: false, needsOptions: true, manualPrice: false });
    // 다른 품목의 분석 실패는 이 품목에 영향이 없다
    expect(
      adjustItemKind(item, [{ code: 'ANALYSIS_FAILED', itemNo: 7 }]).manual,
    ).toBe(false);
    // 측정을 끝까지 못 한 복잡한 모델도 접수 당시 사유로는 수동 단가다(옛 응답에 adjustmentMode가 없을 때)
    expect(
      adjustItemKind({ ...item, adjustmentMode: undefined }, [
        { code: 'COMPLEX_MODEL', itemNo: item.itemNo },
      ]).manual,
    ).toBe(true);
  });

  it('원본이 삭제됐어도 입력은 만들 수 있다(조정은 막히지만 입력 로직은 같다)', () => {
    expect(initialOf(manualDeletedItem()).quantity).not.toBe(undefined);
  });
});

describe('재질 바꾸기', () => {
  it('새 재질에서 쓸 수 없는 후공정과 두께를 뺀다', () => {
    const form = initialOf(computed());
    expect(changeMaterial(form, policy, 'TOUGH')).toMatchObject({
      materialCode: 'TOUGH',
      finishCodes: [],
      layerHeightMm: '',
    });
  });

  it('새 재질도 지원하는 후공정과 두께는 그대로 둔다', () => {
    const form = {
      ...initialOf(computed()),
      layerHeightMm: '0.1',
    };
    expect(changeMaterial(form, policy, 'STD_GREY')).toMatchObject({
      finishCodes: ['POLISH'],
      layerHeightMm: '0.1',
    });
  });
});

describe('바뀐 칸', () => {
  it('후공정은 고른 순서를 따지지 않고 처음 값과 같으면 바뀐 게 아니다', () => {
    const item = computed({
      options: { ...computed().options, finishCodes: ['POLISH', 'PAINT'] },
    });
    const initial = initialOf(item);
    expect(
      changedFields({ ...initial, finishCodes: ['PAINT', 'POLISH'] }, initial),
    ).toEqual([]);
    expect(
      changedFields(
        { ...initial, quantity: ' 10 ', unitPrice: '1000' },
        initial,
      ),
    ).toEqual(['unitPrice']);
  });
});

describe('검증', () => {
  const reason = '고객 요청에 맞춰 조정했어요';

  it('바꾼 게 없으면 오류 없이 변경 없음으로 알린다', () => {
    const result = validateAdjust([inputFor(computed())], reason, '', policy);
    expect(result).toMatchObject({ items: {}, unchanged: true, valid: false });
  });

  it('계산하지 못한 품목은 옵션·단가·납기·출력 방향을 모두 요구한다', () => {
    const result = validateAdjust(
      [inputFor(unpricedItem())],
      reason,
      '',
      policy,
    );
    expect(result.valid).toBe(false);
    expect(Object.keys(result.items[2])).toEqual([
      'materialCode',
      'quantity',
      'unitPrice',
      'leadTimeBusinessDays',
      'orientation',
    ]);
  });

  it('수량은 1~10,000의 정수이고 단가는 1~100,000,000, 납기는 1~365다', () => {
    const item = computed();
    const check = (patch: Partial<AdjustFormInput['form']>) =>
      validateAdjust([inputFor(item, patch)], reason, '', policy).items[1] ??
      {};
    expect(check({ quantity: '0' }).quantity).toContain('1~10,000');
    expect(check({ quantity: '10001' }).quantity).toContain('1~10,000');
    expect(check({ quantity: '1.5' }).quantity).toContain('정수');
    expect(check({ quantity: '' }).quantity).toContain('입력');
    expect(check({ quantity: '10,000' }).quantity).toContain('정수');
    expect(check({ unitPrice: '0' }).unitPrice).toContain('1~100,000,000');
    expect(check({ unitPrice: '100000001' }).unitPrice).toContain(
      '100,000,000',
    );
    expect(check({ unitPrice: '100000000' }).unitPrice).toBeUndefined();
    expect(check({ unitPrice: '12000' }).unitPrice).toBeUndefined();
    // 계산한 품목은 납기·방향을 보내지 않으므로 검사하지도 않는다
    expect(check({ leadTimeBusinessDays: '999', orientation: '' })).toEqual({});
    const manual = unpricedItem();
    const manualCheck = validateAdjust(
      [
        inputFor(manual, {
          materialCode: 'STD_GREY',
          quantity: '1',
          unitPrice: '1000',
          leadTimeBusinessDays: '366',
          orientation: 'ORIGINAL',
        }),
      ],
      reason,
      '',
      policy,
    ).items[2];
    expect(manualCheck.leadTimeBusinessDays).toContain('1~365');
  });

  it('쓸 수 없는 재질·후공정·두께는 막는다', () => {
    const item = computed();
    const check = (patch: Partial<AdjustFormInput['form']>) =>
      validateAdjust([inputFor(item, patch)], reason, '', policy).items[1] ??
      {};
    expect(check({ materialCode: 'FLEX' }).materialCode).toContain(
      '쓸 수 없는',
    );
    expect(check({ materialCode: 'GONE' }).materialCode).toContain(
      '쓸 수 없는',
    );
    expect(check({ materialCode: '' }).materialCode).toContain('골라');
    expect(check({ finishCodes: ['POLISH', 'PAINT'] }).finishCodes).toContain(
      '도색',
    );
    expect(check({ layerHeightMm: '0.2' }).layerHeightMm).toContain('지원하는');
    expect(
      check({ materialCode: 'TOUGH', finishCodes: [], layerHeightMm: '0.05' })
        .layerHeightMm,
    ).toContain('지원하는');
    expect(check({ layerHeightMm: '' }).layerHeightMm).toBeUndefined();
  });

  it('조정 사유는 필수이고 2,000자를 넘을 수 없으며 메모도 같다', () => {
    const changed = [inputFor(computed(), { quantity: '11' })];
    expect(validateAdjust(changed, '  ', '', policy).reason).toContain('입력');
    expect(
      validateAdjust(changed, 'a'.repeat(2001), '', policy).reason,
    ).toContain('2,000자');
    expect(
      validateAdjust(changed, reason, 'a'.repeat(2001), policy).note,
    ).toContain('2,000자');
    expect(validateAdjust(changed, reason, '', policy).valid).toBe(true);
  });
});

describe('요청 만들기', () => {
  const reason = '  수량을 늘렸어요  ';

  it('바꾼 품목만 보내고 계산한 품목에는 납기·출력 방향을 넣지 않는다', () => {
    const other = computed({ itemNo: 5 });
    const request = buildAdjustRequest(
      [inputFor(computed(), { quantity: ' 20 ' }), inputFor(other)],
      reason,
      '  ',
    );
    expect(request).toEqual({
      items: [
        {
          itemNo: 1,
          options: {
            materialCode: 'STD_GREY',
            quantity: 20,
            finishCodes: ['POLISH'],
            layerHeightMm: 0.05,
          },
        },
      ],
      reason: '수량을 늘렸어요',
    });
  });

  it('옵션을 보낼 때는 두께를 비우면 null(기본)로, 메모는 있을 때만 보낸다', () => {
    const request = buildAdjustRequest(
      [inputFor(computed(), { layerHeightMm: '' })],
      reason,
      ' 내부 메모 ',
    );
    expect(request.items[0].options?.layerHeightMm).toBeNull();
    expect(request.note).toBe('내부 메모');
  });

  it('엔진 단가 품목은 단가를 입력했을 때만 수동 단가로 보낸다', () => {
    const request = buildAdjustRequest(
      [inputFor(computed(), { unitPrice: '15000' })],
      reason,
      '',
    );
    expect(request.items).toEqual([{ itemNo: 1, unitPrice: 15000 }]);
  });

  it('수동 단가 품목은 다른 품목만 바꿔도 단가를 다시 보내 유지한다', () => {
    const manual = computed({ pricingSource: 'MANUAL' });
    const request = buildAdjustRequest(
      [inputFor(manual), inputFor(computed({ itemNo: 5 }), { quantity: '3' })],
      reason,
      '',
    );
    expect(request.items).toEqual([
      { itemNo: 1, unitPrice: 13268 },
      expect.objectContaining({ itemNo: 5 }),
    ]);
  });

  it('수동 단가를 지우면 그 품목은 엔진 단가로 다시 계산되도록 목록에서 뺀다', () => {
    const manual = computed({ pricingSource: 'MANUAL' });
    const request = buildAdjustRequest(
      [inputFor(manual, { unitPrice: '' })],
      reason,
      '',
    );
    expect(request.items).toEqual([]);
  });

  it('계산하지 못한 품목은 옵션·단가·납기·출력 방향을 모두 보낸다', () => {
    const request = buildAdjustRequest(
      [
        inputFor(unpricedItem(), {
          materialCode: 'TOUGH',
          quantity: '5',
          layerHeightMm: '0.1',
          unitPrice: '9000',
          leadTimeBusinessDays: '7',
          orientation: 'Y_UP',
        }),
      ],
      reason,
      '',
    );
    expect(request.items).toEqual([
      {
        itemNo: 2,
        options: {
          materialCode: 'TOUGH',
          quantity: 5,
          finishCodes: [],
          layerHeightMm: 0.1,
        },
        unitPrice: 9000,
        leadTimeBusinessDays: 7,
        orientation: 'Y_UP',
      },
    ]);
  });

  it('요청 원문이 남은 분석 성공 품목은 옵션만 보내고 납기·출력 방향은 보내지 않는다', () => {
    const item = unpricedItem({
      analysis: { status: 'SUCCEEDED', failureReason: null, error: null },
    });
    const kind = adjustItemKind(item, []);
    const initial = initialAdjustForm(item, policy, kind);
    const input = {
      itemNo: item.itemNo,
      initial,
      kind,
      form: { ...initial, materialCode: 'TOUGH', quantity: '5' },
    } satisfies AdjustFormInput;
    // 납기·방향 칸이 비어 있어도 오류가 아니다
    expect(validateAdjust([input], '재질을 정했어요', '', policy).valid).toBe(
      true,
    );
    expect(buildAdjustRequest([input], '재질을 정했어요', '')).toEqual({
      items: [
        {
          itemNo: 2,
          options: {
            materialCode: 'TOUGH',
            quantity: 5,
            finishCodes: [],
            layerHeightMm: null,
          },
        },
      ],
      reason: '재질을 정했어요',
    });
  });

  it('요청 원문이 남은 품목은 재질을 정하기 전에는 제출할 수 없다', () => {
    const item = unpricedItem({
      analysis: { status: 'SUCCEEDED', failureReason: null, error: null },
    });
    const kind = adjustItemKind(item, []);
    const initial = initialAdjustForm(item, policy, kind);
    const validation = validateAdjust(
      [{ itemNo: 2, initial, kind, form: initial }],
      '사유',
      '',
      policy,
    );
    expect(validation.items[2]).toMatchObject({
      materialCode: expect.any(String),
      quantity: expect.any(String),
    });
    expect(validation.items[2]).not.toHaveProperty('leadTimeBusinessDays');
    expect(validation.items[2]).not.toHaveProperty('orientation');
  });

  it('고객 요청 원문이 남은 계산 품목은 바꾸지 않아도 옵션을 보낸다', () => {
    const item = computed({ requestedMaterialText: '내열 소재' });
    const request = buildAdjustRequest(
      [inputFor(item), inputFor(computed({ itemNo: 5 }), { quantity: '3' })],
      reason,
      '',
    );
    expect(request.items[0]).toMatchObject({
      itemNo: 1,
      options: { materialCode: 'STD_GREY' },
    });
  });
});
