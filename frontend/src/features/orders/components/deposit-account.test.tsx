// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DepositAccountBox } from './deposit-account';

const writeText = vi.fn<(text: string) => Promise<void>>();

function stubClipboard(clipboard: unknown) {
  Object.defineProperty(navigator, 'clipboard', {
    value: clipboard,
    configurable: true,
  });
}

/** 누르고 클립보드 약속이 끝날 때까지 기다린다 */
async function clickCopy() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^계좌번호 복사/ }));
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  writeText.mockReset();
  stubClipboard(undefined);
});

describe('DepositAccountBox', () => {
  it('은행 · 예금주 · 계좌번호와 청구 금액을 보인다', () => {
    render(<DepositAccountBox amount={27720} />);

    expect(screen.getByText('지역농축협 · 예금주 김싸피')).toBeTruthy();
    expect(screen.getByText('123-4567-8901-23')).toBeTruthy();
    expect(screen.getByText('청구 금액')).toBeTruthy();
    expect(screen.getByText('27,720원')).toBeTruthy();
  });

  it('금액을 주지 않으면 청구 금액 줄을 뺀다', () => {
    render(<DepositAccountBox />);

    expect(screen.getByText('123-4567-8901-23')).toBeTruthy();
    expect(screen.queryByText('청구 금액')).toBeNull();
  });

  it('복사하면 은행과 번호를 넣고 잠깐 복사했어요로 알린 뒤 되돌린다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    writeText.mockResolvedValue();
    stubClipboard({ writeText });
    render(<DepositAccountBox amount={27720} />);

    await clickCopy();

    expect(writeText).toHaveBeenCalledWith('지역농축협 123-4567-8901-23');
    expect(
      screen.getByRole('button', { name: '계좌번호 복사했어요' }),
    ).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(
      '계좌번호를 복사했어요',
    );

    act(() => vi.advanceTimersByTime(2000));

    expect(screen.getByRole('button', { name: '계좌번호 복사' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('클립보드를 쓸 수 없으면 직접 복사하라고 알리고 번호를 골라 둔다', async () => {
    writeText.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    stubClipboard({ writeText });
    render(<DepositAccountBox />);

    await clickCopy();

    expect(screen.getByRole('alert').textContent).toBe(
      '복사하지 못했어요. 계좌번호를 직접 복사해주세요.',
    );
    expect(globalThis.getSelection()?.toString()).toBe('123-4567-8901-23');
    expect(screen.getByRole('button', { name: '계좌번호 복사' })).toBeTruthy();
  });

  it('클립보드가 없는 브라우저(보안 연결 아님)도 같은 안내를 보인다', async () => {
    render(<DepositAccountBox />);

    await clickCopy();

    expect(screen.getByRole('alert').textContent).toBe(
      '복사하지 못했어요. 계좌번호를 직접 복사해주세요.',
    );
  });

  it('실패 뒤 다시 눌러 복사하면 실패 안내를 지운다', async () => {
    writeText.mockRejectedValueOnce(new Error('denied')).mockResolvedValue();
    stubClipboard({ writeText });
    render(<DepositAccountBox />);

    await clickCopy();
    expect(screen.getByRole('alert')).toBeTruthy();

    await clickCopy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(
      '계좌번호를 복사했어요',
    );
  });
});
