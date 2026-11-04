// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
});
