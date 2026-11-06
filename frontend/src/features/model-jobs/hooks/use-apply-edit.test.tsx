// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { useApplyEdit } from './use-apply-edit';

const ACCEPT = 'POST /api/v1/model-jobs/mjb_1/accept';
const REPLACE = 'PUT /api/v1/quotes/Q-261103-0001/items/1/file';

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const onApplied = vi.fn();
  const view = renderHook(() =>
    useApplyEdit({ quoteNo: 'Q-261103-0001', itemNo: 1, onApplied }),
  );
  return { onApplied, ...view };
}

describe('useApplyEdit', () => {
  it('고친 결과를 파일로 등록하고 그 품목의 파일을 바꾼 뒤 견적을 다시 읽게 한다', async () => {
    const calls = fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [REPLACE]: () => json(200, { quoteNo: 'Q-261103-0001', items: [] }),
    });
    const { result, onApplied } = setup();

    let ok = false;
    await act(async () => {
      ok = await result.current.apply('mjb_1');
    });

    expect(ok).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      ACCEPT,
      REPLACE,
    ]);
    expect(calls[1]?.body).toEqual({ fileId: 'fil_9' });
    expect(onApplied).toHaveBeenCalledWith('fil_9');
    expect(result.current.applied).toBe('mjb_1');
    expect(result.current.error).toBeNull();
  });

  it('같은 틱에 두 번 눌러도 한 번만 보낸다', async () => {
    const calls = fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [REPLACE]: () => json(200, {}),
    });
    const { result } = setup();

    await act(async () => {
      await Promise.all([
        result.current.apply('mjb_1'),
        result.current.apply('mjb_1'),
      ]);
    });

    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('어느 단계에서 실패했는지에 따라 할 일을 알리고, 견적에 쓴 것으로 두지 않는다', async () => {
    let replace = apiError(409, 'QUOTE_NOT_EDITABLE');
    fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [REPLACE]: () => replace,
    });
    const { result, onApplied } = setup();

    await act(async () => {
      await result.current.apply('mjb_1');
    });
    expect(result.current.error).toBe('이미 견적을 받은 요청이에요.');

    replace = apiError(500, 'INTERNAL_ERROR');
    await act(async () => {
      await result.current.apply('mjb_1');
    });
    expect(result.current.error).toBe(
      '견적에 쓰지 못했어요. 다시 시도해주세요.',
    );
    expect(result.current.applied).toBeNull();
    expect(onApplied).not.toHaveBeenCalled();
  });

  it('등록 실패는 등록 문구', async () => {
    fakeBackend({ [ACCEPT]: () => apiError(404, 'NOT_FOUND') });
    const { result } = setup();

    await act(async () => {
      await result.current.apply('mjb_1');
    });

    expect(result.current.error).toBe('만든 모양을 찾지 못했어요.');
  });
});
