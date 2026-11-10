// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Checkbox } from './checkbox';

afterEach(cleanup);

describe('Checkbox', () => {
  it('감싼 라벨 글자가 이름이 되고, 라벨을 누르면 바뀐다', () => {
    const onChange = vi.fn();
    render(
      <label>
        <Checkbox onChange={onChange} />
        [필수] 서비스 이용약관
      </label>,
    );

    const box = screen.getByRole<HTMLInputElement>('checkbox', {
      name: '[필수] 서비스 이용약관',
    });
    fireEvent.click(screen.getByText('[필수] 서비스 이용약관'));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(box.checked).toBe(true);
  });

  it('누르는 영역은 상자(20px)보다 넓은 44px이고, 그린 상자 · 체크는 누르기를 입력으로 흘려보낸다', () => {
    const { container } = render(<Checkbox aria-label="동의" />);

    const input = screen.getByRole('checkbox');
    expect(input.classList).toContain('-inset-3');
    expect(input.classList).toContain('opacity-0');
    expect(
      container.querySelector('[data-slot="checkbox"]')?.classList,
    ).toContain('size-5');
    const drawn = container.querySelectorAll('[aria-hidden="true"]');
    expect(drawn).toHaveLength(2);
    for (const part of drawn) {
      expect(part.classList).toContain('pointer-events-none');
    }
  });

  it('오류 · 꺼짐 · 설명 연결은 입력에 그대로 붙고, className은 틀에만 간다', () => {
    const { container } = render(
      <Checkbox
        aria-label="동의"
        aria-invalid
        aria-describedby="agreements-error"
        disabled
        className="mt-1"
      />,
    );
    const box = screen.getByRole<HTMLInputElement>('checkbox');

    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(box.getAttribute('aria-describedby')).toBe('agreements-error');
    expect(box.disabled).toBe(true);
    expect(box.classList).not.toContain('mt-1');
    expect(
      container.querySelector('[data-slot="checkbox"]')?.classList,
    ).toContain('mt-1');
  });

  it('focusRing={false}면 상자에 포커스 선을 긋지 않는다 (칩이 대신 긋는 곳)', () => {
    const { container, rerender } = render(<Checkbox aria-label="연마" />);
    const box = () =>
      container.querySelector('[data-slot="checkbox"] > span')?.className;

    expect(box()).toContain('peer-focus-visible:outline-2');
    rerender(<Checkbox aria-label="연마" focusRing={false} />);
    expect(box()).not.toContain('peer-focus-visible:outline-2');
  });
});
