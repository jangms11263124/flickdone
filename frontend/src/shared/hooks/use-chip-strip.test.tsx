// @vitest-environment jsdom
import { useRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { chipStripMask, revealChip, useChipStrip } from './use-chip-strip';

function Strip({ count }: Readonly<{ count: number }>) {
  const ref = useRef<HTMLUListElement>(null);
  const maskImage = useChipStrip(ref, count);
  return (
    <ul ref={ref} aria-label="칩 줄" style={{ maskImage }}>
      {Array.from({ length: count }, (_, i) => (
        <li key={i}>칩 {i}</li>
      ))}
    </ul>
  );
}

/** jsdom은 배치를 하지 않아 줄 크기와 스크롤 위치를 직접 정한다 */
function size(el: HTMLElement, scrollWidth: number, clientWidth: number) {
  Object.defineProperty(el, 'scrollWidth', {
    configurable: true,
    value: scrollWidth,
  });
  Object.defineProperty(el, 'clientWidth', {
    configurable: true,
    value: clientWidth,
  });
}

function rect(left: number, right: number) {
  return { left, right, top: 0, bottom: 0 } as DOMRect;
}

afterEach(cleanup);

describe('chipStripMask', () => {
  it('더 있는 쪽 끝만 흐리고, 다 보이면 흐리지 않는다', () => {
    expect(chipStripMask(false, false)).toBeUndefined();
    expect(chipStripMask(false, true)).toBe(
      'linear-gradient(to right, black, black calc(100% - 40px), transparent)',
    );
    expect(chipStripMask(true, false)).toBe(
      'linear-gradient(to right, transparent, black 40px, black)',
    );
  });
});

describe('useChipStrip', () => {
  it('넘치면 세로 휠을 옆으로 밀기로 바꾸고, 끝에 닿으면 페이지 스크롤에 맡긴다', () => {
    const { rerender } = render(<Strip count={3} />);
    const list = screen.getByRole('list', { name: '칩 줄' });
    size(list, 600, 300);
    rerender(<Strip count={4} />);

    const down = new WheelEvent('wheel', { deltaY: 50, cancelable: true });
    list.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(list.scrollLeft).toBe(50);

    // 맨 끝에서 더 내리면 막지 않는다
    list.scrollLeft = 300;
    const atEnd = new WheelEvent('wheel', { deltaY: 50, cancelable: true });
    list.dispatchEvent(atEnd);
    expect(atEnd.defaultPrevented).toBe(false);

    // 맨 앞에서 올리면 막지 않는다
    list.scrollLeft = 0;
    const atStart = new WheelEvent('wheel', { deltaY: -50, cancelable: true });
    list.dispatchEvent(atStart);
    expect(atStart.defaultPrevented).toBe(false);
  });

  it('밀면 앞뒤 흐림을 다시 잰다', () => {
    const { rerender } = render(<Strip count={3} />);
    const list = screen.getByRole('list', { name: '칩 줄' });
    size(list, 600, 300);
    rerender(<Strip count={4} />);
    expect(list.style.maskImage).toContain('calc(100% - 40px)');
    expect(list.style.maskImage).not.toContain('transparent, black 40px');

    list.scrollLeft = 150;
    fireEvent.scroll(list);
    expect(list.style.maskImage).toContain('transparent, black 40px');
    expect(list.style.maskImage).toContain('calc(100% - 40px)');
  });

  it('넘치지 않으면 흐리지 않고 휠도 막지 않는다', () => {
    render(<Strip count={2} />);
    const list = screen.getByRole('list', { name: '칩 줄' });
    expect(list.style.maskImage).toBe('');
    const wheel = new WheelEvent('wheel', { deltaY: 50, cancelable: true });
    list.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
  });
});

describe('revealChip', () => {
  it('오른쪽 흐린 끝에 걸린 칩은 흐린 폭만큼 더 밀어 보인다', () => {
    const list = document.createElement('ul');
    const chip = document.createElement('li');
    size(list, 600, 300);
    list.getBoundingClientRect = () => rect(0, 300);
    chip.getBoundingClientRect = () => rect(250, 290);
    revealChip(list, chip);
    expect(list.scrollLeft).toBe(30);
  });

  it('앞이 밀려 흐려져 있으면 왼쪽도 흐린 폭을 남기고, 다 보이면 그대로 둔다', () => {
    const list = document.createElement('ul');
    const chip = document.createElement('li');
    size(list, 600, 300);
    list.scrollLeft = 100;
    list.getBoundingClientRect = () => rect(0, 300);
    chip.getBoundingClientRect = () => rect(10, 60);
    revealChip(list, chip);
    expect(list.scrollLeft).toBe(70);

    chip.getBoundingClientRect = () => rect(100, 150);
    revealChip(list, chip);
    expect(list.scrollLeft).toBe(70);
  });
});
