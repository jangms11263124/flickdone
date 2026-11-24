// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AssistantPanel } from './assistant-panel';

afterEach(cleanup);

/** jsdom은 배치를 하지 않아 스크롤 높이를 직접 정한다 */
function layout(el: HTMLElement, sizes: { scroll: number; client: number }) {
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    value: sizes.scroll,
  });
  Object.defineProperty(el, 'clientHeight', {
    configurable: true,
    value: sizes.client,
  });
}

describe('AssistantPanel 제작 조건 칸', () => {
  it("아래에 더 있어도 '아래 조건 더 보기'를 두지 않는다 (2026-11-13 QA 82번)", () => {
    const { rerender } = render(
      <AssistantPanel
        tab="chat"
        onTabChange={() => {}}
        chat={<p>대화</p>}
        conditions={<p>조건 내용</p>}
        composer={<textarea aria-label="입력" />}
      />,
    );
    const panel = screen.getByText('조건 내용').parentElement!; // NOSONAR S4325 오탐: TS2345
    layout(panel, { scroll: 900, client: 400 });
    rerender(
      <AssistantPanel
        tab="conditions"
        onTabChange={() => {}}
        chat={<p>대화</p>}
        conditions={<p>조건 내용</p>}
        composer={<textarea aria-label="입력" />}
      />,
    );
    expect(
      screen.queryByRole('button', { name: '아래 조건 더 보기' }),
    ).toBeNull();
  });
});
