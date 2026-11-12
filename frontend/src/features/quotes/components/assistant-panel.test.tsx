// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AssistantPanel, type AssistantTab } from './assistant-panel';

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

function renderPanel(tab: AssistantTab = 'conditions') {
  return render(
    <AssistantPanel
      tab={tab}
      onTabChange={() => {}}
      chat={<p>대화</p>}
      conditions={<p>조건 내용</p>}
      composer={<textarea aria-label="입력" />}
    />,
  );
}

/** 조건 내용을 감싼 칸의 바깥이 스크롤되는 칸이다 */
const scroller = () =>
  screen.getByText('조건 내용').parentElement!.parentElement!;

describe('AssistantPanel 제작 조건 칸', () => {
  it('아래에 더 있으면 "아래 조건 더 보기"가 나오고, 누르면 끝까지 내린다', () => {
    const scrollTo = vi.fn();
    const proto = HTMLElement.prototype as HTMLElement & {
      scrollTo: typeof HTMLElement.prototype.scrollTo;
    };
    const original = proto.scrollTo;
    proto.scrollTo = scrollTo;
    try {
      const { rerender } = renderPanel('chat');
      layout(scroller(), { scroll: 900, client: 400 });
      rerender(
        <AssistantPanel
          tab="conditions"
          onTabChange={() => {}}
          chat={<p>대화</p>}
          conditions={<p>조건 내용</p>}
          composer={<textarea aria-label="입력" />}
        />,
      );
      fireEvent.click(
        screen.getByRole('button', { name: '아래 조건 더 보기' }),
      );
      expect(scrollTo).toHaveBeenCalledWith(
        expect.objectContaining({ top: 900 }),
      );
    } finally {
      proto.scrollTo = original;
    }
  });

  it('끝까지 내려 보면 버튼이 사라진다', () => {
    const { rerender } = renderPanel('chat');
    const el = scroller();
    layout(el, { scroll: 900, client: 400 });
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
      screen.getByRole('button', { name: '아래 조건 더 보기' }),
    ).toBeTruthy();
    el.scrollTop = 500;
    fireEvent.scroll(el);
    expect(
      screen.queryByRole('button', { name: '아래 조건 더 보기' }),
    ).toBeNull();
  });

  it('내용이 칸에 다 들어가면 버튼을 두지 않는다', () => {
    renderPanel();
    expect(
      screen.queryByRole('button', { name: '아래 조건 더 보기' }),
    ).toBeNull();
  });
});
