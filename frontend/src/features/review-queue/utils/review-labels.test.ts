import { describe, expect, it } from 'vitest';
import type { ReviewTaskDetail } from '../types';
import {
  aiCallKindLabel,
  analysisFailureLabel,
  analysisStatusLabel,
  excludedWallText,
  fileStatusLabel,
  formatFactor,
  formatPercent,
  formatRatio,
  itemBlocks,
  meshErrorLines,
  operatorMeasureText,
  orientationLabel,
  pricingSourceLabel,
  revisionAuthorLabel,
  reviewActionAvailability,
} from './review-labels';

type Item = ReviewTaskDetail['items'][number];

const item = (itemNo: number, patch: Partial<Item> = {}): Item => ({
  itemNo,
  file: {
    fileId: `file-${itemNo}`,
    name: 'part.stl',
    unit: 'MM',
    status: 'UPLOADED',
    deleted: false,
  },
  analysis: null,
  calcStatus: 'COMPUTED',
  pricingSource: 'ENGINE',
  options: {
    materialCode: 'ABS_LIKE',
    layerHeightMm: 0.05,
    quantity: 1,
    finishCodes: [],
    orientation: 'ORIGINAL',
  },
  requestedMaterialText: null,
  requestedFinishText: null,
  price: {
    unitPrice: 1000,
    quantityDiscountRate: 1,
    lineFixedCost: 0,
    lineTotal: 1000,
    materialCost: 300,
    machineCost: 300,
    finishCost: 0,
    ragTimeFactor: 1,
    ragMaterialFactor: 1,
    cost: 600,
    marginRate: 0.35,
    margin: 400,
  },
  leadTimeBusinessDays: 5,
  dfm: { verdict: 'PASS', checks: [] },
  ragMatches: [],
  wallExcludedObservation: null,
  meshErrors: null,
  ...patch,
});

describe('코드 라벨', () => {
  it('정의된 코드는 한글로, 모르는 코드는 코드 그대로 보인다', () => {
    expect(aiCallKindLabel('SPEC_READ')).toBe('사양서 판독');
    expect(aiCallKindLabel('NEW_KIND')).toBe('NEW_KIND');
    expect(analysisStatusLabel('FAILED')).toBe('분석 실패');
    expect(analysisFailureLabel('QUEUE_TIMEOUT')).toBe('분석 대기 시간 초과');
    expect(fileStatusLabel('INVALID')).toBe('사용할 수 없는 파일');
    expect(orientationLabel('X_UP')).toBe('X축 세움');
    expect(pricingSourceLabel('MANUAL')).toBe('운영자 수동 단가');
    expect(revisionAuthorLabel('OPERATOR')).toBe('운영자 조정');
  });

  it('객체 기본 속성 이름을 코드로 잘못 찾지 않는다', () => {
    expect(aiCallKindLabel('constructor')).toBe('constructor');
    expect(fileStatusLabel('toString')).toBe('toString');
  });
});

describe('숫자 표시', () => {
  it('마진율은 백분율로, 끝의 0은 지운다', () => {
    expect(formatPercent(0.35)).toBe('35%');
    expect(formatPercent(0.3333)).toBe('33.33%');
    expect(formatPercent(0)).toBe('0%');
  });

  it('계수는 곱하는 값으로, 유사도는 소수 넷째 자리까지 보인다', () => {
    expect(formatFactor(1.2048)).toBe('×1.2048');
    expect(formatFactor(1)).toBe('×1');
    expect(formatRatio(0.87314)).toBe('0.8731');
    expect(formatRatio(1)).toBe('1');
  });

  it('벽 두께 제외 관측은 소수 셋째 자리까지 보인다 (S15P31D110-427)', () => {
    expect(excludedWallText(0.072)).toBe('제외 관측 0.072 mm');
    expect(excludedWallText(0.0724)).toBe('제외 관측 0.072 mm');
    expect(excludedWallText(1.5)).toBe('제외 관측 1.5 mm');
  });
});

describe('형상 근거 문구 (S15P31D110-435)', () => {
  const cavity = { ruleCode: 'ENCLOSED_CAVITY' as const, threshold: 0 };

  it('밀폐 공동은 측정 0 · 기준 0 대신 말로 적는다', () => {
    expect(operatorMeasureText({ ...cavity, measured: 0 })).toBe(
      '내부 공간 없음',
    );
    expect(operatorMeasureText({ ...cavity, measured: 1 })).toBe(
      '배출구 없는 내부 공간 있음',
    );
    expect(operatorMeasureText({ ...cavity, measured: null })).toBeNull();
    // 다른 규칙은 05 견적서와 같은 문구
    expect(
      operatorMeasureText({
        ruleCode: 'OVERHANG' as const,
        measured: 0.41,
        threshold: 0.3,
      }),
    ).toBe('측정 41% · 기준 30%');
  });

  it('메시 오류는 구멍 · 잘못 이어진 면 · 교차 면 세 줄, 기록이 없으면 null', () => {
    expect(
      meshErrorLines({
        boundaryEdgeCount: 8,
        holeCount: 2,
        nonManifoldEdgeCount: 1,
        nonManifoldVertexCount: 3,
        selfIntersection: 'NOT_CHECKED',
        selfIntersectionPointMm: null,
      }),
    ).toEqual([
      { label: '열린 구멍', value: '2개 (열린 모서리 8개)' },
      { label: '잘못 이어진 면', value: '모서리 1개 · 꼭짓점 3개' },
      { label: '서로 교차하는 면', value: '교차 면 확인 못 함' },
    ]);
    expect(meshErrorLines(null)).toBeNull();
  });

  it('개수가 모두 0이고 교차가 없으면 개수로 잡히지 않는 문제라고 한 줄로 적는다 (!436 리뷰 P4)', () => {
    const zero = {
      boundaryEdgeCount: 0,
      holeCount: 0,
      nonManifoldEdgeCount: 0,
      nonManifoldVertexCount: 0,
      selfIntersectionPointMm: null,
    };
    expect(meshErrorLines({ ...zero, selfIntersection: 'NONE' })).toEqual([
      {
        label: '형상 문제',
        value:
          '개수로 잡히지 않는 문제 (면 방향 · 찌그러진 면 · 겹친 면 · 부피 등)',
      },
    ]);
    // 교차가 있으면 세 줄 그대로
    expect(
      meshErrorLines({ ...zero, selfIntersection: 'FOUND' })?.at(-1),
    ).toEqual({ label: '서로 교차하는 면', value: '교차 면 있음' });
  });
});

describe('처리 가능 여부', () => {
  it('가격이 있고 파일이 정상이면 승인·조정·반려 모두 가능하다', () => {
    const availability = reviewActionAvailability({
      status: 'OPEN',
      reasons: [],
      items: [item(1), item(2)],
    });
    expect(availability).toMatchObject({
      open: true,
      canApprove: true,
      canAdjust: true,
      canReject: true,
      noPriceItemNos: [],
      unusableFileItemNos: [],
    });
  });

  it('가격 없는 품목이 있으면 승인할 수 없고 조정·반려는 가능하다', () => {
    const availability = reviewActionAvailability({
      status: 'OPEN',
      reasons: [],
      items: [item(1), item(3, { price: null, calcStatus: 'NOT_COMPUTED' })],
    });
    expect(availability.noPriceItemNos).toEqual([3]);
    expect(availability.canApprove).toBe(false);
    expect(availability.canAdjust).toBe(true);
    expect(availability.canReject).toBe(true);
  });

  it('원본이 삭제됐거나 INVALID인 품목이 있으면 반려만 가능하다', () => {
    const deleted = item(1, {
      file: { ...item(1).file, deleted: true },
    });
    const invalid = item(2, {
      file: { ...item(2).file, status: 'INVALID' },
    });
    const availability = reviewActionAvailability({
      status: 'OPEN',
      reasons: [],
      items: [deleted, invalid, item(3)],
    });
    expect(availability.unusableFileItemNos).toEqual([1, 2]);
    expect(availability).toMatchObject({
      canApprove: false,
      canAdjust: false,
      canReject: true,
    });
  });

  it('금지 키워드 사유가 있으면 다른 사유와 섞여도 승인·조정을 막고 반려만 가능하다', () => {
    for (const reasons of [
      [{ code: 'PROHIBITED_KEYWORD' }],
      [{ code: 'HIGH_AMOUNT' }, { code: 'PROHIBITED_KEYWORD' }],
    ]) {
      const availability = reviewActionAvailability({
        status: 'OPEN',
        reasons,
        items: [item(1)],
      });
      expect(availability).toMatchObject({
        prohibitedKeyword: true,
        canApprove: false,
        canAdjust: false,
        canReject: true,
      });
    }
    expect(
      reviewActionAvailability({
        status: 'OPEN',
        reasons: [{ code: 'KEYWORD' }],
        items: [item(1)],
      }),
    ).toMatchObject({ prohibitedKeyword: false, canApprove: true });
  });

  it('이미 처리된 건은 아무것도 할 수 없다', () => {
    for (const status of ['APPROVED', 'ADJUSTED', 'REJECTED'] as const) {
      expect(
        reviewActionAvailability({ status, reasons: [], items: [item(1)] }),
      ).toMatchObject({
        open: false,
        canApprove: false,
        canAdjust: false,
        canReject: false,
      });
    }
  });

  it('품목 막힘 조건을 구분한다', () => {
    expect(itemBlocks(item(1))).toEqual([]);
    expect(itemBlocks(item(1, { price: null }))).toEqual(['NO_PRICE']);
    expect(
      itemBlocks(item(1, { file: { ...item(1).file, status: 'INVALID' } })),
    ).toEqual(['FILE_INVALID']);
    // 삭제된 파일이 INVALID이기도 하면 삭제로만 센다
    expect(
      itemBlocks(
        item(1, {
          price: null,
          file: { ...item(1).file, status: 'INVALID', deleted: true },
        }),
      ),
    ).toEqual(['NO_PRICE', 'FILE_DELETED']);
  });
});
