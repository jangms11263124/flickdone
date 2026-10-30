// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FinalizeConfirm } from './finalize-confirm';

afterEach(cleanup);

function renderConfirm() {
  const onOpenChange = vi.fn();
  const onConfirm = vi.fn();
  render(
    <FinalizeConfirm open onOpenChange={onOpenChange} onConfirm={onConfirm} />,
  );
  return { onOpenChange, onConfirm };
}

describe('FinalizeConfirm', () => {
  it('받으면 검토 중에는 고칠 수 없다는 것을 알리고, 조건 고치기에 먼저 포커스를 둔다', () => {
    renderConfirm();
    const dialog = screen.getByRole('dialog', {
      name: '운영자 확인이 필요해요',
    });
    expect(dialog.textContent).toContain(
      '확인하는 동안에는 견적을 고칠 수 없어요. 결과는 메일로 알려드릴게요.',
    );
    expect(document.activeElement?.textContent).toBe('조건 고치기');
  });

  it('조건 고치기는 받지 않고 닫는다', () => {
    const { onOpenChange, onConfirm } = renderConfirm();
    fireEvent.click(screen.getByRole('button', { name: '조건 고치기' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('이대로 받기를 누르면 받는다', () => {
    const { onConfirm } = renderConfirm();
    fireEvent.click(screen.getByRole('button', { name: '이대로 받기' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
