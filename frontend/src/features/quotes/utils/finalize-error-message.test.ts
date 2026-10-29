import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { quoteEditErrorMessage } from './finalize-error-message';

const names: Record<number, string> = { 2: 'gear_old.stl' };
const nameOf = (itemNo: number) => names[itemNo];

describe('quoteEditErrorMessage', () => {
  it('details.itemNo의 파일 이름을 넣는다', () => {
    expect(
      quoteEditErrorMessage(
        new ApiError(422, 'FILE_INVALID', '', { itemNo: 2 }),
        nameOf,
      ),
    ).toBe('gear_old.stl을 읽을 수 없어요. 파일을 바꿔 주세요.');
    expect(
      quoteEditErrorMessage(
        new ApiError(400, 'MATERIAL_FINISH_INCOMPATIBLE', '', { itemNo: 2 }),
        nameOf,
      ),
    ).toBe('gear_old.stl: 고른 재질에는 쓸 수 없는 후처리가 있어요.');
  });

  it('품목을 모르면 "한 파일"로', () => {
    expect(
      quoteEditErrorMessage(new ApiError(400, 'VALIDATION_FAILED', ''), nameOf),
    ).toBe('한 파일의 조건을 다시 확인해 주세요.');
  });

  it('분석 대기 · 모르는 오류', () => {
    expect(
      quoteEditErrorMessage(
        new ApiError(409, 'QUOTE_NOT_READY', '', { itemNos: [1] }),
        nameOf,
      ),
    ).toBe('분석이 끝나지 않은 파일이 있어요. 끝나면 다시 눌러 주세요.');
    expect(quoteEditErrorMessage(new Error('boom'), nameOf)).toBe(
      '처리하지 못했어요. 잠시 후 다시 시도해 주세요.',
    );
  });
});
