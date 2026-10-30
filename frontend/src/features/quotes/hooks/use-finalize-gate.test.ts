// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFinalizeGate } from './use-finalize-gate';
import type { ReviewPreview, ReviewPreviewState } from './use-review-preview';

const REVIEW: ReviewPreview = {
  notice: '운영자가 확인 중입니다. 확인이 끝나면 견적 결과를 안내해 드려요.',
  itemNos: new Set([2]),
};

afterEach(cleanup);

function known(preview: ReviewPreview | null): ReviewPreviewState {
  return { preview, known: true, check: vi.fn(() => Promise.resolve(preview)) };
}

/** 판정 전: check가 부른 미리보기 응답을 테스트가 정한다 */
function unknown() {
  let answer: (preview: ReviewPreview | null) => void = () => {};
  const state: ReviewPreviewState = {
    preview: null,
    known: false,
    check: vi.fn(
      () =>
        new Promise<ReviewPreview | null>((resolve) => {
          answer = resolve;
        }),
    ),
  };
  return { state, answer: (preview: ReviewPreview | null) => answer(preview) };
}

function renderGate(review: ReviewPreviewState) {
  const finalize = vi.fn();
  const view = renderHook(() => useFinalizeGate(review, finalize));
  return { ...view, finalize };
}

describe('useFinalizeGate', () => {
  it('검토 대상이면 받지 않고 확인 창을 연다', () => {
    const { result, finalize } = renderGate(known(REVIEW));
    act(() => result.current.request());
    expect(result.current.confirmOpen).toBe(true);
    expect(finalize).not.toHaveBeenCalled();
  });

  it('검토 대상이 아니면 확인 창 없이 바로 받는다', () => {
    const { result, finalize } = renderGate(known(null));
    act(() => result.current.request());
    expect(result.current.confirmOpen).toBe(false);
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it('판정 전이면 판정을 받아 온 뒤 정한다(검토 대상 → 확인 창)', async () => {
    const { state, answer } = unknown();
    const { result, finalize } = renderGate(state);

    act(() => result.current.request());
    expect(result.current.checking).toBe(true);
    expect(state.check).toHaveBeenCalledTimes(1);
    expect(finalize).not.toHaveBeenCalled();

    await act(async () => answer(REVIEW));
    expect(result.current.checking).toBe(false);
    expect(result.current.confirmOpen).toBe(true);
    expect(finalize).not.toHaveBeenCalled();
  });

  it('판정 전에 눌렀는데 판정을 못 받으면 받는다(서버가 다시 판정)', async () => {
    const { state, answer } = unknown();
    const { result, finalize } = renderGate(state);

    act(() => result.current.request());
    await act(async () => answer(null));

    expect(result.current.confirmOpen).toBe(false);
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it('확인 창의 이대로 받기는 한 번만 받고, 닫기는 받지 않는다', () => {
    const { result, finalize } = renderGate(known(REVIEW));
    act(() => result.current.request());

    act(() => result.current.setConfirmOpen(false));
    expect(finalize).not.toHaveBeenCalled();

    act(() => result.current.request());
    act(() => result.current.confirm());
    act(() => result.current.confirm());
    expect(result.current.confirmOpen).toBe(false);
    expect(finalize).toHaveBeenCalledTimes(1);
  });
});
