// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api/api-error';
import type { ReviewQueueSource, ReviewResolution } from '../types';
import { ReviewProcessing } from './review-processing';
import { pricedItem, richDetail, unpricedItem } from './review-queue.fixtures';

afterEach(cleanup);

const approved: ReviewResolution = {
  taskId: 'task-1',
  status: 'APPROVED',
  quote: {
    quoteNo: 'Q-1',
    status: 'QUOTED',
    expiresAt: '2026-11-30T14:59:00Z',
  },
};
const adjusted: ReviewResolution = {
  taskId: 'task-1',
  status: 'ADJUSTED',
  quote: {
    quoteNo: 'Q-1',
    status: 'QUOTED',
    expiresAt: '2026-11-30T14:59:00Z',
  },
};
const rejected: ReviewResolution = {
  taskId: 'task-1',
  status: 'REJECTED',
  quote: { quoteNo: 'Q-1', status: 'REJECTED', expiresAt: null },
};

function setup(
  patch: Partial<Pick<ReviewQueueSource, 'approve' | 'reject' | 'adjust'>> = {},
  detail = richDetail({ items: [pricedItem()] }),
) {
  const source = {
    approve: vi.fn<ReviewQueueSource['approve']>().mockResolvedValue(approved),
    reject: vi.fn<ReviewQueueSource['reject']>().mockResolvedValue(rejected),
    adjust: vi.fn<ReviewQueueSource['adjust']>().mockResolvedValue(adjusted),
    ...patch,
  };
  const onResolved = vi.fn();
  const task = { ...detail, taskId: 'task-1' };
  render(
    <ReviewProcessing task={task} source={source} onResolved={onResolved} />,
  );
  return { source, onResolved };
}

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name });
const dialog = () => screen.queryByRole('dialog');
const field = (name: RegExp) =>
  screen.getByLabelText(name) as HTMLTextAreaElement;
const apiError = (
  status: number,
  code: string,
  details: Record<string, unknown> = {},
) => new ApiError(status, code, '서버 메시지', details);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('승인', () => {
  it('확인 대화상자에서 메모 없이 승인하면 본문 없이 보내고 결과를 알린다', async () => {
    const { source, onResolved } = setup();
    fireEvent.click(button('승인'));
    expect(
      screen.getByRole('heading', { name: '이 견적을 승인할까요?' }),
    ).toBeTruthy();
    fireEvent.click(button('승인하기'));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(source.approve).toHaveBeenCalledWith('task-1', {});
    expect(source.reject).not.toHaveBeenCalled();
    expect(onResolved).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toContain(
      '승인했어요. 견적 유효기간이 새로 시작돼',
    );
    expect(screen.getByRole('status').textContent).toContain('2026');
  });

  it('메모는 앞뒤 공백을 뗀 값만 보낸다', async () => {
    const { source } = setup();
    fireEvent.click(button('승인'));
    fireEvent.change(field(/운영자 메모/), {
      target: { value: '  단가 재확인함  ' },
    });
    fireEvent.click(button('승인하기'));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(source.approve).toHaveBeenCalledWith('task-1', {
      note: '단가 재확인함',
    });
  });

  it('공백만 입력한 메모는 보내지 않는다', async () => {
    const { source } = setup();
    fireEvent.click(button('승인'));
    fireEvent.change(field(/운영자 메모/), { target: { value: '   ' } });
    fireEvent.click(button('승인하기'));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(source.approve).toHaveBeenCalledWith('task-1', {});
  });

  it('2000자를 넘는 메모는 보내지 않고 입력 아래에 알린다', () => {
    const { source } = setup();
    fireEvent.click(button('승인'));
    fireEvent.change(field(/운영자 메모/), {
      target: { value: 'a'.repeat(2001) },
    });
    fireEvent.click(button('승인하기'));
    expect(source.approve).not.toHaveBeenCalled();
    expect(screen.getByText('메모는 2,000자 이하로 적어주세요.')).toBeTruthy();
    expect(document.activeElement).toBe(field(/운영자 메모/));
  });

  it('취소하면 보내지 않고 다시 열면 입력이 비어 있다', () => {
    const { source } = setup();
    fireEvent.click(button('승인'));
    fireEvent.change(field(/운영자 메모/), { target: { value: '작성 중' } });
    fireEvent.click(button('취소'));
    expect(dialog()).toBeNull();
    fireEvent.click(button('승인'));
    expect(field(/운영자 메모/).value).toBe('');
    expect(source.approve).not.toHaveBeenCalled();
  });

  it('결과 메일과 새 유효기간을 안내한다', () => {
    setup();
    fireEvent.click(button('승인'));
    const text = screen.getByRole('dialog').textContent;
    expect(text).toContain('고객에게 견적이 도착하고 유효기간이 새로 시작돼요');
    expect(text).toContain('고객에게 결과 메일이 가요');
  });

  it('금지 키워드 건은 승인을 열 수 없고 반려만 할 수 있다고 알린다', () => {
    setup(
      {},
      richDetail({
        items: [pricedItem()],
        reasons: [{ code: 'HIGH_AMOUNT' }, { code: 'PROHIBITED_KEYWORD' }],
      }),
    );
    expect(button('승인').disabled).toBe(true);
    expect(button('품목 조정').disabled).toBe(true);
    expect(button('반려').disabled).toBe(false);
    expect(
      screen.getByText('금지 키워드가 있는 견적이라 반려만 할 수 있어요.'),
    ).toBeTruthy();
    fireEvent.click(button('승인'));
    expect(dialog()).toBeNull();
  });

  it('가격 없는 품목이 있으면 승인을 열 수 없다', () => {
    setup({}, richDetail({ items: [pricedItem(), unpricedItem()] }));
    expect(button('승인').disabled).toBe(true);
    fireEvent.click(button('승인'));
    expect(dialog()).toBeNull();
  });
});

describe('반려', () => {
  it('사유는 고객 반려 메일에 전달되고 메모는 고객에게 보이지 않는다고 구분해 안내한다', () => {
    setup();
    fireEvent.click(button('반려'));
    const dialogText = screen.getByRole('dialog').textContent;
    expect(dialogText).toContain('고객에게 반려 메일로 전달돼요');
    expect(dialogText).toContain('고객이 이해할 수 있게 적어주세요');
    expect(dialogText).toContain('고객에게는 보이지 않아요');
    expect(dialogText).toContain('고객에게 반려 메일이 가요');
    // 사유 칸 설명은 사유 입력에 연결돼 함께 읽힌다
    expect(field(/반려 사유/).getAttribute('aria-describedby')).toBeTruthy();
  });

  it('사유가 비어 있으면 보내지 않고 사유 입력으로 포커스를 옮긴다', () => {
    const { source } = setup();
    fireEvent.click(button('반려'));
    fireEvent.click(button('반려하기'));
    expect(source.reject).not.toHaveBeenCalled();
    expect(screen.getByText('반려 사유를 입력해주세요.')).toBeTruthy();
    expect(document.activeElement).toBe(field(/반려 사유/));
    expect(field(/반려 사유/).getAttribute('aria-invalid')).toBe('true');
  });

  it('공백만 있는 사유도 비어 있는 것으로 본다', () => {
    const { source } = setup();
    fireEvent.click(button('반려'));
    fireEvent.change(field(/반려 사유/), { target: { value: '  \n ' } });
    fireEvent.click(button('반려하기'));
    expect(source.reject).not.toHaveBeenCalled();
    expect(screen.getByText('반려 사유를 입력해주세요.')).toBeTruthy();
  });

  it('2000자를 넘는 사유는 보내지 않는다', () => {
    const { source } = setup();
    fireEvent.click(button('반려'));
    fireEvent.change(field(/반려 사유/), {
      target: { value: 'a'.repeat(2001) },
    });
    fireEvent.click(button('반려하기'));
    expect(source.reject).not.toHaveBeenCalled();
    expect(
      screen.getByText('반려 사유는 2,000자 이하로 적어주세요.'),
    ).toBeTruthy();
  });

  it('사유와 메모를 다듬어 보내고 반려했다고 알린다', async () => {
    const { source, onResolved } = setup();
    fireEvent.click(button('반려'));
    fireEvent.change(field(/반려 사유/), {
      target: { value: ' 도면이 불량이에요 ' },
    });
    fireEvent.change(field(/운영자 메모/), { target: { value: ' 재요청 ' } });
    fireEvent.click(button('반려하기'));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(source.reject).toHaveBeenCalledWith('task-1', {
      reason: '도면이 불량이에요',
      note: '재요청',
    });
    expect(onResolved).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toBe(
      '반려했어요. 견적이 반려 처리됐어요.',
    );
  });

  it('파일을 쓸 수 없는 건도 반려는 할 수 있다', async () => {
    const { source } = setup(
      {},
      richDetail({ items: [pricedItem(), unpricedItem()] }),
    );
    fireEvent.click(button('반려'));
    fireEvent.change(field(/반려 사유/), { target: { value: '사유' } });
    fireEvent.click(button('반려하기'));
    await waitFor(() => expect(source.reject).toHaveBeenCalled());
  });
});

describe('요청 중과 실패', () => {
  it('요청 중에는 버튼이 잠기고 닫히지 않으며 같은 건을 두 번 보내지 않는다', async () => {
    const pending = deferred<ReviewResolution>();
    const { source } = setup({
      approve: vi.fn<ReviewQueueSource['approve']>(() => pending.promise),
    });
    fireEvent.click(button('승인'));
    fireEvent.click(button('승인하기'));
    const submit = button('승인하는 중');
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute('aria-busy')).toBe('true');
    expect(button('취소').disabled).toBe(true);
    // 폼을 다시 제출하거나 Esc로 닫으려 해도 요청은 하나이고 대화상자가 남는다
    fireEvent.submit(submit.closest('form')!); // NOSONAR: 단언을 빼면 tsc 오류(TS2345)가 나서 유지한다(결정 D5 ①)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(dialog()).not.toBeNull();
    expect(source.approve).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(approved));
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it('다른 운영자가 먼저 처리했으면(409) 대화상자를 닫고 안내한 뒤 다시 조회한다', async () => {
    const { onResolved } = setup({
      approve: vi
        .fn<ReviewQueueSource['approve']>()
        .mockRejectedValue(apiError(409, 'REVIEW_ALREADY_RESOLVED')),
    });
    fireEvent.click(button('승인'));
    fireEvent.click(button('승인하기'));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.getByRole('status').textContent).toBe(
      '다른 운영자가 이미 처리한 검토 건이에요. 최신 상태를 불러왔어요.',
    );
    expect(onResolved).toHaveBeenCalledTimes(1);
  });

  it('반려도 409면 같은 안내를 보인다', async () => {
    const { onResolved } = setup({
      reject: vi
        .fn<ReviewQueueSource['reject']>()
        .mockRejectedValue(apiError(409, 'REVIEW_ALREADY_RESOLVED')),
    });
    fireEvent.click(button('반려'));
    fireEvent.change(field(/반려 사유/), { target: { value: '사유' } });
    fireEvent.click(button('반려하기'));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.getByRole('status').textContent).toContain(
      '다른 운영자가 이미 처리한 검토 건',
    );
    expect(onResolved).toHaveBeenCalledTimes(1);
  });

  it('서버가 승인 불가 사유로 거절하면 대화상자에 알리고 입력은 두며 다시 조회한다', async () => {
    const { source, onResolved } = setup({
      approve: vi
        .fn<ReviewQueueSource['approve']>()
        .mockRejectedValue(
          apiError(409, 'QUOTE_PRICE_REQUIRED', { itemNos: [2] }),
        ),
    });
    fireEvent.click(button('승인'));
    fireEvent.change(field(/운영자 메모/), { target: { value: '메모' } });
    fireEvent.click(button('승인하기'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('품목 2에 가격이 없어');
    expect(dialog()).not.toBeNull();
    expect(field(/운영자 메모/).value).toBe('메모');
    expect(onResolved).toHaveBeenCalledTimes(1);
    // 잠금이 풀려 닫거나 다시 시도할 수 있다
    expect(button('승인하기').disabled).toBe(false);
    expect(source.approve).toHaveBeenCalledTimes(1);
  });

  it('네트워크 오류는 대화상자에 알리고 처리 여부를 확인하려고 다시 조회하며 다시 시도할 수 있다', async () => {
    const approve = vi
      .fn<ReviewQueueSource['approve']>()
      .mockRejectedValueOnce(apiError(0, NETWORK_ERROR))
      .mockResolvedValueOnce(approved);
    const { onResolved } = setup({ approve });
    fireEvent.click(button('승인'));
    fireEvent.click(button('승인하기'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('서버에 연결할 수 없어요');
    expect(onResolved).toHaveBeenCalledTimes(1);
    fireEvent.click(button('승인하기'));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(approve).toHaveBeenCalledTimes(2);
    expect(onResolved).toHaveBeenCalledTimes(2);
  });

  it('금지 키워드 거절(409)은 대화상자에 알리고 다시 조회하지 않는다', async () => {
    const { onResolved } = setup({
      approve: vi
        .fn<ReviewQueueSource['approve']>()
        .mockRejectedValue(apiError(409, 'PROHIBITED_KEYWORD_REJECT_ONLY')),
    });
    fireEvent.click(button('승인'));
    fireEvent.click(button('승인하기'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      '금지 키워드가 있는 견적이라 반려만 할 수 있어요.',
    );
    expect(dialog()).not.toBeNull();
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('다시 조회한 결과 이미 처리된 건이면 열려 있던 대화상자를 닫고 알린다', async () => {
    const approve = vi
      .fn<ReviewQueueSource['approve']>()
      .mockRejectedValue(apiError(0, NETWORK_ERROR));
    const onResolved = vi.fn();
    const detail = richDetail({ items: [pricedItem()] });
    const view = render(
      <ReviewProcessing
        task={{ ...detail, taskId: 'task-1' }}
        source={{ approve, reject: vi.fn(), adjust: vi.fn() }}
        onResolved={onResolved}
      />,
    );
    fireEvent.click(button('승인'));
    fireEvent.click(button('승인하기'));
    await screen.findByRole('alert');
    // 요청이 서버에서는 처리됐고, 다시 조회한 상세가 처리된 상태로 온다
    view.rerender(
      <ReviewProcessing
        task={{ ...detail, taskId: 'task-1', status: 'APPROVED' }}
        source={{ approve, reject: vi.fn(), adjust: vi.fn() }}
        onResolved={onResolved}
      />,
    );
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.getByRole('status').textContent).toBe(
      '이미 처리된 검토 건이에요. 최신 상태를 불러왔어요.',
    );
    expect(
      screen.getByText('이미 처리된 검토 건이라 다시 처리할 수 없어요.'),
    ).toBeTruthy();
  });

  it('요청 중에 처리된 상태가 와도 응답이 올 때까지 대화상자를 두고 응답이 안내를 정한다', async () => {
    const pending = deferred<ReviewResolution>();
    const approve = vi.fn<ReviewQueueSource['approve']>(() => pending.promise);
    const detail = richDetail({ items: [pricedItem()] });
    const view = render(
      <ReviewProcessing
        task={{ ...detail, taskId: 'task-1' }}
        source={{ approve, reject: vi.fn(), adjust: vi.fn() }}
        onResolved={vi.fn()}
      />,
    );
    fireEvent.click(button('승인'));
    fireEvent.click(button('승인하기'));
    view.rerender(
      <ReviewProcessing
        task={{ ...detail, taskId: 'task-1', status: 'APPROVED' }}
        source={{ approve, reject: vi.fn(), adjust: vi.fn() }}
        onResolved={vi.fn()}
      />,
    );
    expect(dialog()).not.toBeNull();
    await act(async () => pending.resolve(approved));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.getByRole('status').textContent).toContain('승인했어요');
  });

  it('다시 열면 앞선 오류와 완료 안내는 지워진다', async () => {
    setup({
      approve: vi
        .fn<ReviewQueueSource['approve']>()
        .mockRejectedValue(apiError(500, 'INTERNAL_ERROR')),
    });
    fireEvent.click(button('승인'));
    fireEvent.click(button('승인하기'));
    await screen.findByRole('alert');
    fireEvent.click(button('취소'));
    fireEvent.click(button('승인'));
    expect(within(screen.getByRole('dialog')).queryByRole('alert')).toBeNull();
  });
});

describe('처리 기능이 없을 때', () => {
  it('source가 없으면 처리 버튼을 누를 수 없다', () => {
    render(
      <ReviewProcessing
        task={{ ...richDetail({ items: [pricedItem()] }), taskId: 'task-1' }}
        onResolved={vi.fn()}
      />,
    );
    expect(button('승인').disabled).toBe(true);
    expect(button('반려').disabled).toBe(true);
  });
});

describe('안내', () => {
  it('승인·조정·반려가 모두 연결되면 연결 전 안내를 보이지 않는다', () => {
    setup();
    expect(screen.queryByText(/아직 연결되지 않았어요/)).toBeNull();
    expect(button('품목 조정').disabled).toBe(false);
  });

  it('품목 조정을 누르면 조정 대화상자가 열린다', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    setup();
    fireEvent.click(button('품목 조정'));
    expect(
      screen.getByRole('heading', { name: '품목을 조정할까요?' }),
    ).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
