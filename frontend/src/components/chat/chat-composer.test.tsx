// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatComposer } from './chat-composer';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Composer({
  onSend,
  initial = '',
  disabled,
}: Readonly<{
  onSend: (text: string) => void;
  initial?: string;
  disabled?: boolean;
}>) {
  const [value, setValue] = useState(initial);
  return (
    <ChatComposer
      label="AI에게 보낼 글"
      hint="사진도 함께 보낼 수 있어요"
      value={value}
      onValueChange={setValue}
      onSend={onSend}
      disabled={disabled}
    />
  );
}

const input = () => screen.getByRole('textbox', { name: 'AI에게 보낼 글' });
const sendButton = () => screen.getByRole('button', { name: '보내기' });

describe('ChatComposer', () => {
  it('입력값이 외부에서 한도보다 길게 채워져도 버튼·Enter로 전송하지 않는다', () => {
    const onSend = vi.fn();
    const { rerender } = render(
      <ChatComposer
        label="AI에게 보낼 글"
        value={'가'.repeat(501)}
        onValueChange={vi.fn()}
        onSend={onSend}
        maxLength={500}
      />,
    );
    fireEvent.keyDown(input(), { key: 'Enter' });
    fireEvent.click(sendButton());
    expect(onSend).not.toHaveBeenCalled();
    rerender(
      <ChatComposer
        label="AI에게 보낼 글"
        value={'가'.repeat(500)}
        onValueChange={vi.fn()}
        onSend={onSend}
        maxLength={500}
      />,
    );
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('가'.repeat(500));
  });
  it('쓰기 시작하면 쓴 글자 수와 한도를 보이고, 다 차면 빨간 글로 바꾼다 (QA 글자 수 표시)', () => {
    const Limited = ({ max }: { max: number }) => {
      const [value, setValue] = useState('');
      return (
        <ChatComposer
          label="AI에게 보낼 글"
          value={value}
          onValueChange={setValue}
          onSend={vi.fn()}
          maxLength={max}
        />
      );
    };
    render(<Limited max={5} />);
    expect(screen.queryByText(/^\d+\/\d/)).toBeNull();
    fireEvent.change(input(), { target: { value: '고양이' } });
    // 글자 수는 입력 칸 안 오른쪽에 둔다(칸 밖 줄로 두면 입력창이 위로 밀렸다)
    const count = screen.getByText(
      (_, el) => el?.tagName === 'P' && el.textContent === '3/5자',
    );
    expect(count.className).not.toContain('text-danger');
    expect(input().getAttribute('aria-describedby')).toContain(count.id);
    fireEvent.change(input(), { target: { value: '고양이 키' } });
    expect(
      screen.getByText(
        (_, el) => el?.tagName === 'P' && el.textContent === '5/5자',
      ).className,
    ).toContain('text-danger');
    cleanup();

    // 한도가 아주 크면(해석 2만 자) 거의 찼을 때만 보인다
    render(<Limited max={20_000} />);
    fireEvent.change(input(), { target: { value: '고양이' } });
    expect(screen.queryByText(/20,000/)).toBeNull();
    fireEvent.change(input(), { target: { value: 'a'.repeat(16_000) } });
    expect(
      screen.getByText(
        (_, el) => el?.tagName === 'P' && el.textContent === '16,000/20,000자',
      ),
    ).toBeTruthy();
  });

  it('보낼 글이 있을 때만 보내기 버튼이 켜지고, 앞뒤 공백을 뺀 글을 보낸다', () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);

    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input(), { target: { value: '   ' } });
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(input(), { target: { value: '  흰색 5개  ' } });
    fireEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith('흰색 5개');
  });

  it('Enter로 보내고, Shift+Enter · 한글 조합 중 Enter는 보내지 않는다', () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} initial="금요일까지" />);

    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('금요일까지');
  });

  it('Ctrl+Enter · ⌘+Enter도 보내고, 한글 조합 중이면 보내지 않는다', () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} initial="다음 주 금요일까지" />);

    fireEvent.keyDown(input(), {
      key: 'Enter',
      ctrlKey: true,
      isComposing: true,
    });
    fireEvent.keyDown(input(), { key: 'Enter', ctrlKey: true, shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input(), { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(input(), { key: 'Enter', metaKey: true });
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend).toHaveBeenLastCalledWith('다음 주 금요일까지');
  });

  it('터치 화면(휴대폰)에서는 Enter가 줄바꿈이고 버튼으로 보낸다 (키보드를 붙여 Ctrl+Enter를 누르면 보낸다)', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)',
    }));
    const onSend = vi.fn();
    render(<Composer onSend={onSend} initial="5개" />);

    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith('5개');
    fireEvent.keyDown(input(), { key: 'Enter', ctrlKey: true });
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it('보내지 못한 까닭은 칸 아래 빨간 글로 바로 읽고, 안내와 함께 칸 설명으로 잇는다', () => {
    render(
      <ChatComposer
        label="답"
        hint="사진도 함께 보낼 수 있어요"
        error="답을 더 짧게 써주세요"
        value="가"
        onValueChange={vi.fn()}
        onSend={vi.fn()}
      />,
    );
    const field = screen.getByRole('textbox', { name: '답' });
    const alert = screen.getByRole('alert');
    const hint = screen.getByText('사진도 함께 보낼 수 있어요');

    expect(alert.textContent).toBe('답을 더 짧게 써주세요');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe(
      `${alert.id} ${hint.id}`,
    );
  });

  it('입력 칸 아래 안내를 입력 칸 설명으로 잇는다', () => {
    render(<Composer onSend={vi.fn()} />);
    const hint = screen.getByText('사진도 함께 보낼 수 있어요');

    expect(input().getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('키 안내는 키보드 화면에만 보이고, 입력 칸 설명으로 잇지 않는다 (터치 화면은 Enter가 줄바꿈)', () => {
    render(
      <ChatComposer
        label="AI에게 보낼 글"
        keyHint
        value=""
        onValueChange={vi.fn()}
        onSend={vi.fn()}
      />,
    );
    const keys = screen.getByText('Enter 보내기 · Shift+Enter 줄바꿈');

    expect(keys.className).toContain('pointer-coarse:hidden');
    expect(input().getAttribute('aria-describedby')).toBeNull();
  });

  it('잠기면 쓰지도 보내지도 못한다', () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} initial="5개" disabled />);

    expect((input() as HTMLTextAreaElement).disabled).toBe(true);
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('보내기 버튼 하나가 키보드 화면은 Enter 그림, 터치 화면은 파란 화살표로 보이고 Enter 그림을 눌러도 보낸다', () => {
    const onSend = vi.fn();
    const { container } = render(
      <ChatComposer
        value="고양이"
        onValueChange={vi.fn()}
        onSend={onSend}
        label="글"
      />,
    );

    expect(screen.getAllByRole('button', { name: '보내기' })).toHaveLength(1);
    expect(sendButton().className).toContain('pointer-coarse:bg-primary');
    const mark = container.querySelector('svg.lucide-corner-down-left');
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
    expect(mark?.getAttribute('class')).toContain('pointer-coarse:hidden');
    fireEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith('고양이');
  });
});
