// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import { useAcceptModelJob } from './use-accept-model-job';

const ACCEPT = 'POST /api/v1/model-jobs/mjb_1/accept';
const ADD = 'POST /api/v1/quotes/Q-261103-0001/items';
const QUOTE = 'GET /api/v1/quotes/Q-261103-0001';

const draftQuote = (fileIds: string[]) => ({
  quoteNo: 'Q-261103-0001',
  status: 'DRAFT',
  items: fileIds.map((fileId, i) => ({ itemNo: i + 1, file: { fileId } })),
});

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const onAdded = vi.fn();
  const view = renderHook(() =>
    useAcceptModelJob({ quoteNo: 'Q-261103-0001', onAdded }),
  );
  return { onAdded, ...view };
}

describe('useAcceptModelJob', () => {
  it('결과를 파일로 등록하고 그 파일을 견적 품목으로 넣은 뒤 제작 조건으로 보낸다', async () => {
    const calls = fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [ADD]: () => json(201, { itemNo: 2 }),
    });
    const { result, onAdded } = setup();

    let ok = false;
    await act(async () => {
      ok = await result.current.proceed('mjb_1');
    });

    expect(ok).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([ACCEPT, ADD]);
    expect(calls[1]?.body).toEqual({ fileId: 'fil_9' });
    expect(onAdded).toHaveBeenCalledWith('fil_9');
  });

  it('등록할 이름을 주면 accept 본문 fileName으로 보낸다', async () => {
    const calls = fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [ADD]: () => json(201, { itemNo: 2 }),
    });
    const { result } = setup();

    await act(async () => {
      await result.current.proceed('mjb_1', '아기 고양이 피규어');
    });

    expect(calls[0]?.body).toEqual({ fileName: '아기 고양이 피규어' });
  });

  it('두 번 눌러도 한 번만 보내고, 이미 넣은 파일은 견적에 있으면 다시 넣지 않는다', async () => {
    let items = ['fil_1'];
    const calls = fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [ADD]: () => {
        items = [...items, 'fil_9'];
        return json(201, { itemNo: 2 });
      },
      [QUOTE]: () => json(200, draftQuote(items)),
    });
    const { result, onAdded } = setup();

    await act(async () => {
      await Promise.all([
        result.current.proceed('mjb_1'),
        result.current.proceed('mjb_1'),
      ]);
    });
    expect(countCalls(calls, ACCEPT)).toBe(1);
    expect(countCalls(calls, ADD)).toBe(1);

    await act(async () => {
      await result.current.proceed('mjb_1');
    });
    expect(countCalls(calls, QUOTE)).toBe(1);
    expect(countCalls(calls, ADD)).toBe(1);
    expect(onAdded).toHaveBeenCalledTimes(2);

    // 고객이 제작 조건에서 그 품목을 지웠으면 다시 넣는다
    items = ['fil_1'];
    await act(async () => {
      await result.current.proceed('mjb_1');
    });
    expect(countCalls(calls, ADD)).toBe(2);
    expect(onAdded).toHaveBeenCalledTimes(3);
  });

  it('품목 추가 응답을 놓쳤으면 다음에는 견적을 읽어 이미 들어갔는지 본다', async () => {
    let lost = true;
    const calls = fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [ADD]: () => {
        if (lost) throw new TypeError('Failed to fetch');
        return json(201, { itemNo: 2 });
      },
      [QUOTE]: () => json(200, draftQuote(['fil_1', 'fil_9'])),
    });
    const { result, onAdded } = setup();

    await act(async () => {
      await result.current.proceed('mjb_1');
    });
    expect(result.current.error).toBe(
      '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
    );
    expect(onAdded).not.toHaveBeenCalled();

    lost = false;
    await act(async () => {
      await result.current.proceed('mjb_1');
    });

    expect(countCalls(calls, QUOTE)).toBe(1);
    expect(countCalls(calls, ADD)).toBe(1);
    expect(onAdded).toHaveBeenCalledWith('fil_9');
    expect(result.current.error).toBeNull();
  });

  it('놓친 추가가 실제로 들어가지 않았으면 다시 넣는다', async () => {
    let lost = true;
    const calls = fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [ADD]: () => {
        if (lost) throw new TypeError('Failed to fetch');
        return json(201, { itemNo: 2 });
      },
      [QUOTE]: () => json(200, draftQuote(['fil_1'])),
    });
    const { result, onAdded } = setup();

    await act(async () => {
      await result.current.proceed('mjb_1');
    });
    lost = false;
    await act(async () => {
      await result.current.proceed('mjb_1');
    });

    expect(countCalls(calls, ADD)).toBe(2);
    expect(onAdded).toHaveBeenCalledTimes(1);
  });

  it('업무 오류는 할 일 문구로 알린다', async () => {
    fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [ADD]: () => apiError(409, 'QUOTE_NOT_EDITABLE'),
    });
    const { result, onAdded } = setup();

    await act(async () => {
      await result.current.proceed('mjb_1');
    });

    expect(result.current.error).toBe('이미 견적을 받은 요청이에요.');
    expect(result.current.accepting).toBe(false);
    expect(onAdded).not.toHaveBeenCalled();
  });

  it('견적이 없으면 견적을 찾지 못했다고 알린다', async () => {
    fakeBackend({
      [ACCEPT]: () => json(200, { fileId: 'fil_9' }),
      [ADD]: () => apiError(404, 'NOT_FOUND'),
    });
    const { result } = setup();

    await act(async () => {
      await result.current.proceed('mjb_1');
    });

    expect(result.current.error).toBe(
      '견적을 찾지 못했어요. 새로고침해주세요.',
    );
  });

  it('없는 작업이면 찾지 못했다고 알린다', async () => {
    fakeBackend({ [ACCEPT]: () => apiError(404, 'NOT_FOUND') });
    const { result } = setup();

    await act(async () => {
      await result.current.proceed('mjb_1');
    });

    expect(result.current.error).toBe('만든 모양을 찾지 못했어요.');
  });
});
