// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalog, draftQuote } from '../utils/test-interpret';
import { ItemConditions } from './item-conditions';

const LONG = 'phone_holder_with_cable_slot_and_magnetic_mount_bracket_v12.stl';

function renderLongName() {
  const [first] = draftQuote().items;
  return render(
    <ItemConditions
      quoteNo="Q-1"
      item={{ ...first, file: { ...first.file, name: LONG } }}
      materials={catalog.materials}
      finishes={catalog.finishes}
      dueDate={null}
      onChange={vi.fn()}
      onDueDateChange={vi.fn()}
      onApplyToAll={vi.fn()}
    />,
  );
}

describe('ItemConditions 긴 파일 이름', () => {
  afterEach(cleanup);

  it('조건 칸의 열이 긴 이름 폭으로 늘지 않고, 이름이 남은 폭 안에서 가운데가 줄어든다 (docs/ui-rules.md 4.2)', () => {
    // 열을 정하지 않은 grid는 열 최소 폭이 줄이기 전 전체 이름 폭이 되어 탭 칸이 옆으로 넘친다.
    // jsdom은 폭을 재지 못해 열 정의(grid-cols-1 = minmax(0, 1fr))로 확인한다
    const { container } = renderLongName();

    expect(container.firstElementChild?.className).toContain('grid-cols-1');
    // 이름(MiddleTruncate)은 '모든 파일에 적용' 옆 남은 폭을 채우고 그 안에서 줄어든다
    const name = screen.getByText(LONG).parentElement;
    expect(name?.className).toContain('flex-1');
    expect(name?.querySelector(`[title="${LONG}"]`)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '모든 파일에 적용' }),
    ).toBeTruthy();
  });
});
