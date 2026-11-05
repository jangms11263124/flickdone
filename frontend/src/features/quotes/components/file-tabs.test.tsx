// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
    expect(
      screen.getByRole('button', { name: /^2\.stl\s*운영자 확인$/ }),
    ).toBeTruthy();
  });

  it('검토 대상 품목은 준비 상태 대신 검토 대상을 쓰고 연한 경고색으로 칠한다', () => {
    renderTabs(new Set([2]));
    const target = screen.getByRole('button', { name: /^2\.stl\s*검토 대상$/ });
    expect(target.className).toContain('bg-warning-bg');
    const other = screen.getByRole('button', { name: '1.stl' });
    expect(other.className).not.toContain('bg-warning-bg');
  });
});
