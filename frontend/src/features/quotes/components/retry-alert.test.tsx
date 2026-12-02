// @vitest-environment jsdom
import { useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RetryAlert } from './retry-alert';

afterEach(cleanup);

describe('RetryAlert', () => {
  it('빨간 상자 없이 빨간 문구와 옅은 파랑 작은 버튼을 두고, 누르면 다시 한다', () => {
    const onRetry = vi.fn();
    render(
      <RetryAlert
        message="견적을 만들지 못했어요. 잠시 후 다시 시도해주세요."
        actionLabel="다시 시도"
        onRetry={onRetry}
      />,
    );

    const alert = screen.getByRole('alert');
    // 빨간 상자 위의 버튼은 색이 부딪혀 상자를 두지 않는다 (docs/ui-rules.md 2.3)
    expect(alert.className).not.toContain('bg-danger-bg');
    expect(alert.textContent).toContain(
      '견적을 만들지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    // 두 문장은 문장마다 줄을 바꾼다
    expect(alert.querySelectorAll('br')).toHaveLength(1);

    const retry = screen.getByRole('button', { name: '다시 시도' });
    expect(retry.dataset.variant).toBe('soft');
    expect(retry.dataset.size).toBe('sm');
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('대화상자 안 목록을 다시 불러오면 생긴 첫 입력으로 포커스를 옮긴다(대화상자 틀로 빠져도)', async () => {
    let succeed: () => void = () => {};
    function CatalogDialog() {
      const [state, setState] = useState<'failed' | 'loading' | 'ready'>(
        'failed',
      );
      succeed = () => setState('ready');
      return (
        <Dialog open>
          <DialogContent>
            <DialogHeader showCloseButton={false}>
              <DialogTitle>조건 바꾸기</DialogTitle>
              <DialogDescription>재질을 골라주세요</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <section>
                {state === 'failed' && (
                  <RetryAlert
                    message="재질 목록을 불러오지 못했어요."
                    actionLabel="다시 불러오기"
                    onRetry={() => setState('loading')}
                  />
                )}
                {state === 'loading' && <p>조건을 불러오는 중이에요</p>}
                {state === 'ready' && <input aria-label="수량" />}
              </section>
            </DialogBody>
          </DialogContent>
        </Dialog>
      );
    }
    render(<CatalogDialog />);
    const retry = screen.getByRole('button', { name: '다시 불러오기' });
    retry.focus();
    fireEvent.click(retry);
    // 버튼이 사라지면 포커스는 body나 대화상자 틀로 빠진다
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: '다시 불러오기' }),
      ).toBeNull(),
    );
    expect(document.activeElement?.tagName).not.toBe('INPUT');

    act(() => succeed());

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: '수량' }),
      ),
    );
  });
});
