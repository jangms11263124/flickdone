// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFinalizeGate } from './use-finalize-gate';
import {
  CHECK_FAILED,
  type ReviewPreview,
  type ReviewPreviewState,
} from './use-estimate-preview';

type CheckResult = Awaited<ReturnType<ReviewPreviewState['check']>>;

const REVIEW: ReviewPreview = {
  notice: '운영자가 확인 중입니다. 확인이 끝나면 견적 결과를 안내해 드려요.',
  itemNos: new Set([2]),
  reasons: [
    {
      code: 'QUANTITY_LIMIT',
      itemNo: 2,
      ruleCode: null,
      threshold: null,
      limitKrw: null,
    },
  ],
};

afterEach(cleanup);

function known(preview: ReviewPreview | null): ReviewPreviewState {
  return {
    preview,
    known: true,
    checkFailed: false,
    check: vi.fn(() => Promise.resolve(preview)),
  };
}

/** 판정 전: check가 부른 미리보기 응답을 테스트가 정한다 */
function unknown(checkFailed = false) {
  let answer: (result: CheckResult) => void = () => {};
  const state: ReviewPreviewState = {
    preview: null,
    known: false,
    checkFailed,
    check: vi.fn(
      () =>
        new Promise<CheckResult>((resolve) => {
          answer = resolve;
        }),
    ),
  };
  return { state, answer: (result: CheckResult) => answer(result) };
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

  it('검토 대상이 아니면 확인 창 없이 확인 표시 없이 받는다', () => {
    const { result, finalize } = renderGate(known(null));
    act(() => result.current.request());
    expect(result.current.confirmOpen).toBe(false);
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenCalledWith(false, expect.any(Function));
  });

  it('서버가 확인을 요구하면(409) 확인 창을 열고, 이대로 받기는 acceptReview로 보낸다', () => {
    const { result, finalize } = renderGate(known(null));
    act(() => result.current.request());
    const onReviewConfirmationRequired = finalize.mock.calls[0]?.[1] as
      (() => void) | undefined;
    act(() => onReviewConfirmationRequired?.());
    expect(result.current.confirmOpen).toBe(true);

    act(() => result.current.confirm());
    expect(finalize).toHaveBeenCalledTimes(2);
    expect(finalize).toHaveBeenLastCalledWith(true, expect.any(Function));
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

  it('판정 전에 눌러 검토 대상이 아니라고 받으면 바로 받는다', async () => {
    const { state, answer } = unknown();
    const { result, finalize } = renderGate(state);

    act(() => result.current.request());
    await act(async () => answer(null));

    expect(result.current.confirmOpen).toBe(false);
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it('판정을 못 받으면(오류 · 시간 초과) 받지 않고 잠금만 푼다', async () => {
    const { state, answer } = unknown();
    const { result, finalize } = renderGate(state);

    act(() => result.current.request());
    await act(async () => answer(CHECK_FAILED));

    expect(result.current.checking).toBe(false);
    expect(result.current.confirmOpen).toBe(false);
    expect(finalize).not.toHaveBeenCalled();
  });

  it('못 받았다고 알린 뒤 같은 값으로 한 번 더 누르면 판정 없이 받는다', () => {
    const { state } = unknown(true);
    const { result, finalize } = renderGate(state);

    act(() => result.current.request());

    expect(state.check).not.toHaveBeenCalled();
    expect(result.current.checking).toBe(false);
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
    expect(finalize).toHaveBeenCalledWith(true, expect.any(Function));
  });
});
