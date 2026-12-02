// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatePicker } from './date-picker';

/** Tab으로 들어갈 수 있는 날 칸 (하나뿐이어야 한다) */
const tabbableDays = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-day]')].filter(
    (day) => day.tabIndex === 0,
  );

afterEach(cleanup);

describe('DatePicker', () => {
  it('달을 넘기면 키보드가 머무는 날도 그 달의 첫날로 옮겨 Tab으로 들어갈 수 있다', () => {
    render(
      <DatePicker value={null} onValueChange={vi.fn()} min="2026-11-13" />,
    );
    fireEvent.click(screen.getByRole('button', { name: /날짜 고르기/ }));
    expect(tabbableDays().map((day) => day.dataset.day)).toEqual([
      '2026-11-13',
    ]);

    fireEvent.click(screen.getByRole('button', { name: '다음 달' }));
    expect(screen.getByRole('group', { name: '2026년 12월' })).toBeTruthy();
    expect(tabbableDays().map((day) => day.dataset.day)).toEqual([
      '2026-12-01',
    ]);

    // 고를 수 있는 첫날이 있는 달로 돌아오면 그날(min)에 머문다
    fireEvent.click(screen.getByRole('button', { name: '이전 달' }));
    expect(tabbableDays().map((day) => day.dataset.day)).toEqual([
      '2026-11-13',
    ]);
  });

  it('화살표 키로 날을 옮기고, 달을 넘으면 그 달로 넘겨 그날에 포커스한다', async () => {
    render(
      <DatePicker
        value="2026-11-28"
        onValueChange={vi.fn()}
        min="2026-11-13"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /2026\. 11\. 28\./ }));
    const [start] = tabbableDays();
    expect(start.dataset.day).toBe('2026-11-28');

    fireEvent.keyDown(start, { key: 'ArrowDown' });
    expect(screen.getByRole('group', { name: '2026년 12월' })).toBeTruthy();
    expect(tabbableDays().map((day) => day.dataset.day)).toEqual([
      '2026-12-05',
    ]);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect((document.activeElement as HTMLElement | null)?.dataset.day).toBe(
      '2026-12-05',
    );

    // 고를 수 있는 첫날(min)보다 앞으로는 옮기지 않는다
    fireEvent.click(screen.getByRole('button', { name: '이전 달' }));
    const [first] = tabbableDays();
    expect(first.dataset.day).toBe('2026-11-13');
    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(tabbableDays().map((day) => day.dataset.day)).toEqual([
      '2026-11-13',
    ]);
  });

  it('저장한 날이 이미 지났으면 고를 수 있는 첫날에서 시작한다', () => {
    const onValueChange = vi.fn();
    render(
      <DatePicker
        value="2026-11-01"
        onValueChange={onValueChange}
        min="2026-11-13"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /2026\. 11\. 1\./ }));
    const [day] = tabbableDays();
    expect(day.dataset.day).toBe('2026-11-13');
    expect(day.disabled).toBe(false);
    fireEvent.click(day);
    expect(onValueChange).toHaveBeenCalledWith('2026-11-13');
  });
});
