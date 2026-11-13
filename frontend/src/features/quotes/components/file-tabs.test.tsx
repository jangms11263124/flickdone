// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftQuoteItem } from '../api/quotes-api';
import type { ItemReadiness } from '../utils/item-readiness';
import { FileTabs } from './file-tabs';

afterEach(cleanup);

function entry(itemNo: number, readiness: ItemReadiness) {
  const item: DraftQuoteItem = {
    itemNo,
    file: { fileId: `fil_${itemNo}`, name: `${itemNo}.stl` },
    draftOptions: null,
    options: {
      materialCode: 'STD_GREY',
      quantity: 5,
      finishCodes: [],
      layerHeightMm: null,
    },
  };
  return { item, readiness };
}

function renderTabs(reviewItemNos?: ReadonlySet<number>) {
  render(
    <FileTabs
      items={[entry(1, 'ready'), entry(2, 'review')]}
      selectedNo={1}
      onSelect={() => {}}
      onAdd={() => {}}
      reviewItemNos={reviewItemNos}
    />,
  );
}

describe('FileTabs', () => {
  it('준비된 파일은 표시 없이, 아닌 파일만 상태를 보인다', () => {
    renderTabs();
    expect(screen.getByRole('button', { name: '1.stl' })).toBeTruthy();
    expect(screen.getByTitle('1').textContent).toBe('1');
    expect(
      screen.getByRole('button', { name: /^2\.stl\s*운영자 확인$/ }),
    ).toBeTruthy();
  });

  it('검토 대상 품목은 준비 상태 대신 검토 대상을 쓰고 연한 경고색으로 칠한다', () => {
    renderTabs(new Set([2]));
    const target = screen.getByRole('button', { name: /^2\.stl\s*검토 대상$/ });
    expect(target.closest('li')?.className).toContain('bg-warning-bg');
    const other = screen.getByRole('button', { name: '1.stl' });
    expect(other.closest('li')?.className).not.toContain('bg-warning-bg');
  });

  it('고른 탭 안에만 삭제 ✕를 두고, 누르면 그 품목을 알린다', () => {
    const onRemove = vi.fn();
    const onSelect = vi.fn();
    render(
      <FileTabs
        items={[entry(1, 'ready'), entry(2, 'needsMaterial')]}
        selectedNo={2}
        onSelect={onSelect}
        onAdd={() => {}}
        onRemove={onRemove}
      />,
    );
    expect(screen.queryByRole('button', { name: '1.stl 삭제' })).toBeNull();
    const remove = screen.getByRole('button', { name: '2.stl 삭제' });
    // ✕는 탭 버튼 밖(같은 탭 칸 안)에 있어 누르면 탭을 고르지 않는다
    const tab = screen.getByRole('button', { name: /^2\.stl\s*재질 필요$/ });
    expect(tab.contains(remove)).toBe(false);
    expect(tab.closest('li')?.contains(remove)).toBe(true);
    fireEvent.click(remove);
    expect(onRemove).toHaveBeenCalledWith(
      expect.objectContaining({ itemNo: 2 }),
    );
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('잠겨 있으면 ✕를 누를 수 없고, onRemove가 없으면 ✕를 두지 않는다', () => {
    const { rerender } = render(
      <FileTabs
        items={[entry(1, 'ready')]}
        selectedNo={1}
        onSelect={() => {}}
        onAdd={() => {}}
        onRemove={() => {}}
        removeDisabled
      />,
    );
    expect(
      (screen.getByRole('button', { name: '1.stl 삭제' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    rerender(
      <FileTabs
        items={[entry(1, 'ready')]}
        selectedNo={1}
        onSelect={() => {}}
        onAdd={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: '1.stl 삭제' })).toBeNull();
  });
});
