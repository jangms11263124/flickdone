// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ChatLog } from './chat-log';

afterEach(cleanup);

it.each([true, false])(
  '대화의 자체 스크롤이 %s일 때 새 메시지의 스크롤 처리를 따른다',
  (scrollable) => {
    const { rerender } = render(
      <ChatLog label="대화" scrollable={scrollable} scrollKey={1}>
        첫 글
      </ChatLog>,
    );
    const region = screen.getByRole('region', {
      name: scrollable ? '대화 스크롤' : '대화 기록',
    });
    Object.defineProperty(region, 'scrollHeight', {
      value: 200,
      configurable: true,
    });
    rerender(
      <ChatLog label="대화" scrollable={scrollable} scrollKey={2}>
        두 번째 글
      </ChatLog>,
    );
    expect(region.scrollTop).toBe(scrollable ? 200 : 0);
    expect(region.tabIndex).toBe(scrollable ? 0 : -1);
  },
);
