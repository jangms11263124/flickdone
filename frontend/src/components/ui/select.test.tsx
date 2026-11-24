// @vitest-environment jsdom
import * as React from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Field } from './field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './select';
import { chooseOption, fillSelectDom } from './test-select';

fillSelectDom();
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ALL = 'ALL';

/** 08 상태처럼 Field 안에서 '전체'를 따로 정한 값으로 두고 고른다 */
function StatusSelect({
  onValueChange,
  error,
}: Readonly<{
  onValueChange?: (value: string) => void;
  error?: string;
}>) {
  const [value, setValue] = React.useState(ALL);
  return (
    <Field label="상태" description="고르면 바로 보여요" error={error}>
      <Select
        value={value}
        onValueChange={(next) => {
          setValue(next);
          onValueChange?.(next);
        }}
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>전체</SelectItem>
          <SelectItem value="RECEIVED">접수</SelectItem>
          <SelectItem value="PRINTING">제작 중</SelectItem>
          <SelectItem value="SHIPPED">출고</SelectItem>
        </SelectContent>
      </Select>
    </Field>
  );
}

describe('Select', () => {
  it('Field 안이면 열기 칸이 label 이름 · 설명 · 오류를 받고, 입력 칸 모양이다', () => {
    render(<StatusSelect error="상태를 골라주세요." />);

    const trigger = screen.getByRole('combobox', { name: '상태' });
    const id = trigger.id;
    expect(id).toBeTruthy();
    expect(screen.getByText('상태').getAttribute('for')).toBe(id);
    expect(trigger.getAttribute('aria-describedby')).toBe(
      `${id}-description ${id}-error`,
    );
    expect(trigger.getAttribute('aria-invalid')).toBe('true');
    // 브라우저 기본 select가 아닌 button이라 마우스로 누를 때는 포커스 링이 생기지 않는다
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.className).toContain('min-h-11');
    expect(trigger.className).toContain('rounded-field');
    expect(trigger.textContent).toBe('전체');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('누르면 칸 너비의 목록이 열리고, 고른 항목은 체크와 함께 보이며, 다른 항목을 누르면 고르고 닫는다', async () => {
    const onValueChange = vi.fn();
    render(<StatusSelect onValueChange={onValueChange} />);
    const trigger = screen.getByRole('combobox', { name: '상태' });

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.dataset.state).toBe('open');
    const listbox = screen.getByRole('listbox');
    expect(listbox.dataset.slot).toBe('select-content');
    // 칸 아래 6px에 칸과 같은 너비로, 카드 색 · 테두리 · 모서리로 연다
    expect(listbox.className).toContain('w-(--radix-select-trigger-width)');
    expect(listbox.className).toContain('bg-popover');
    expect(listbox.className).toContain('rounded-card');
    expect(listbox.className).toContain('border-border');

    const all = screen.getByRole('option', { name: '전체' });
    expect(all.dataset.state).toBe('checked');
    expect(all.querySelector('svg')).not.toBeNull();
    const shipped = screen.getByRole('option', { name: '출고' });
    expect(shipped.dataset.state).toBe('unchecked');
    expect(shipped.querySelector('svg')).toBeNull();
    expect(shipped.className).toContain('min-h-11');

    fireEvent.click(shipped);
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('SHIPPED');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger.textContent).toBe('출고');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    // 닫으면 열기 칸으로 포커스가 돌아온다
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('키보드로 열어 화살표로 옮기고 Enter로 고르며, Esc는 고르지 않고 닫는다', async () => {
    const onValueChange = vi.fn();
    render(<StatusSelect onValueChange={onValueChange} />);
    const trigger = screen.getByRole('combobox', { name: '상태' });
    trigger.focus();

    fireEvent.keyDown(trigger, { key: 'Enter' });
    // 열면 고른 항목으로 포커스가 간다
    const all = await screen.findByRole('option', { name: '전체' });
    await waitFor(() => expect(document.activeElement).toBe(all));
    expect(all.dataset.highlighted).toBe('');

    // 옮기기는 Radix가 다음 틱에 한다
    fireEvent.keyDown(all, { key: 'ArrowDown' });
    const received = screen.getByRole('option', { name: '접수' });
    await waitFor(() => expect(document.activeElement).toBe(received));
    expect(received.dataset.highlighted).toBe('');
    fireEvent.keyDown(received, { key: 'Enter' });
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('RECEIVED');
    expect(screen.queryByRole('listbox')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const listbox = await screen.findByRole('listbox');
    fireEvent.keyDown(listbox, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onValueChange).toHaveBeenCalledOnce();
    expect(trigger.textContent).toBe('접수');
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('마우스 · 손가락으로 닫으면 열기 칸에 링 없이 돌아오고, 키보드로 닫으면 링이 보이게 돌아온다', async () => {
    render(<StatusSelect />);
    const trigger = screen.getByRole('combobox', { name: '상태' });
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const triggerFocusOptions = () =>
      focus.mock.calls
        .filter((_, index) => focus.mock.contexts[index] === trigger)
        .map(([options]) => options);

    // 연 칸을 다시 누르거나 바깥을 누르면 닫힌다
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    // 바깥 누르기는 Radix가 연 다음 틱부터 받는다. 고른 항목으로 포커스가 가면 받을 준비가 끝났다
    const all = screen.getByRole('option', { name: '전체' });
    await waitFor(() => expect(document.activeElement).toBe(all));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(triggerFocusOptions().at(-1)).toEqual({
      preventScroll: true,
      focusVisible: false,
    });

    focus.mockClear();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('listbox'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(triggerFocusOptions().at(-1)).toEqual({ preventScroll: true });
  });

  it('Field 밖에서도 쓰고, 고른 값을 바로 넘긴다', () => {
    const onValueChange = vi.fn();
    render(
      <Select defaultValue="b" onValueChange={onValueChange}>
        <SelectTrigger aria-label="정렬">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">최신순</SelectItem>
          <SelectItem value="b">오래된순</SelectItem>
        </SelectContent>
      </Select>,
    );
    const trigger = screen.getByRole('combobox', { name: '정렬' });
    expect(trigger.id).toBe('');
    expect(trigger.hasAttribute('aria-describedby')).toBe(false);

    chooseOption(trigger, '최신순');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('a');
    expect(trigger.textContent).toBe('최신순');
  });
});
