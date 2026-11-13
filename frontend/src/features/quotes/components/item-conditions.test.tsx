// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalog, draftQuote } from '../utils/test-interpret';
import { ItemConditions } from './item-conditions';

const LONG = 'phone_holder_with_cable_slot_and_magnetic_mount_bracket_v12.stl';

function renderLongName(expectedDueDate: string | null = null) {
  const [first] = draftQuote().items;
  return render(
    <ItemConditions
      quoteNo="Q-1"
      item={{ ...first, file: { ...first.file, name: LONG } }}
      materials={catalog.materials}
      finishes={catalog.finishes}
      dueDate={null}
      expectedDueDate={expectedDueDate}
      onChange={vi.fn()}
      onDueDateChange={vi.fn()}
    />,
  );
}

describe('ItemConditions 긴 파일 이름', () => {
  afterEach(cleanup);

  it('조건 칸의 열이 긴 이름 폭으로 늘지 않고, 파일 이름 · 모든 파일에 적용 줄은 두지 않는다 (QA 81 · 84번)', () => {
    // 열을 정하지 않은 grid는 열 최소 폭이 줄이기 전 전체 이름 폭이 되어 탭 칸이 옆으로 넘친다.
    // jsdom은 폭을 재지 못해 열 정의(grid-cols-1 = minmax(0, 1fr))로 확인한다
    const { container } = renderLongName();

    expect(container.firstElementChild?.className).toContain('grid-cols-1');
    expect(screen.queryByText(LONG)).toBeNull();
    expect(
      screen.queryByRole('button', { name: '모든 파일에 적용' }),
    ).toBeNull();
  });
});

describe('ItemConditions 안내', () => {
  afterEach(cleanup);

  it('고른 재질에서 못 쓰는 후처리는 칩을 빼고 다른 재질에서 고를 수 있다고 알린다', () => {
    renderLongName();

    // 스탠다드 그레이는 연마 · 도색만 된다 (test-interpret.ts 재질 목록)
    expect(screen.getByRole('checkbox', { name: /연마/ })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /투명 코팅/ })).toBeNull();
    expect(screen.queryByText(/불가/)).toBeNull();
    expect(
      screen.getByText('투명 코팅은 다른 재질에서 고를 수 있어요'),
    ).toBeTruthy();
  });

  it('희망 수령일이 비었으면 비워 두면 가장 빠르게 만든다고 알린다', () => {
    renderLongName();

    expect(screen.getByText('비워 두면 가장 빠르게 만들어요')).toBeTruthy();
    expect(screen.queryByText('실제 일정은 조건 확인 후 안내해요')).toBeNull();
  });

  it('예상 납기를 알면 수량 칸 아래에 보인다 (QA 85번)', () => {
    renderLongName('2026-11-20');

    const due = screen.getByText(/^예상 납기 11월 20일/);
    // 수량 칸과 같은 묶음에 있고, 희망 수령일 칸에는 없다
    expect(due.parentElement?.textContent).toContain('수량');
    expect(due.parentElement?.textContent).not.toContain('희망 수령일');
  });
});
