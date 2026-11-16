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
