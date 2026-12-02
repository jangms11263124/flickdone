// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemBoundary } from './item-boundary';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Row({ value }: Readonly<{ value: { name: string } | null }>) {
  if (!value) throw new Error('응답 칸이 빠졌어요');
  return <li>{value.name}</li>;
}

describe('ItemBoundary', () => {
  it('한 줄이 오류를 내면 그 줄만 대체로 바꾸고 다른 줄은 그대로 보인다', () => {
    // React가 잡은 오류를 콘솔에 남기는 것을 시험 출력에서 숨긴다
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const items = [{ name: '첫 줄' }, null, { name: '셋째 줄' }];
    render(
      <ul>
        {items.map((item) => (
          <ItemBoundary
            key={item?.name ?? '빠진 줄'}
            resetKey={item}
            fallback={<li>일부 정보를 불러오지 못했어요</li>}
          >
            <Row value={item} />
          </ItemBoundary>
        ))}
      </ul>,
    );
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(
      ['첫 줄', '일부 정보를 불러오지 못했어요', '셋째 줄'],
    );
  });

  it('목록을 다시 받아 값이 바뀌면 다시 그린다', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = (value: { name: string } | null) => (
      <ul>
        <ItemBoundary resetKey={value} fallback={<li>대체</li>}>
          <Row value={value} />
        </ItemBoundary>
      </ul>
    );
    const { rerender } = render(view(null));
    expect(screen.getByRole('listitem').textContent).toBe('대체');
    rerender(view({ name: '고쳐진 줄' }));
    expect(screen.getByRole('listitem').textContent).toBe('고쳐진 줄');
  });
});
