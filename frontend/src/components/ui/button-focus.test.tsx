// @vitest-environment jsdom
import { createRef } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from './button';

afterEach(cleanup);

// 꺼진 버튼에서 브라우저가 포커스를 문서(body)로 빼는 것(focus fixup)을 흉내 낸다.
// jsdom은 빼지 않고 꺼진 요소의 blur()도 무시해서, 잠깐 둔 칸에 포커스를 주고 그 칸을 지운다
const loseFocus = () => {
  const spot = document.createElement('input');
  document.body.append(spot);
  spot.focus();
  spot.remove();
};

describe('Button 포커스 되돌리기', () => {
  it('키보드로 누른 버튼이 처리 중에 꺼졌다 다시 켜지면 포커스를 되돌린다', () => {
    const { rerender } = render(<Button>로그인</Button>);
    const button = screen.getByRole('button', { name: '로그인' });
    button.focus();

    rerender(
      <Button loading loadingText="로그인하는 중">
        로그인
      </Button>,
    );
    loseFocus();
    expect(document.activeElement).toBe(document.body);

    rerender(<Button>로그인</Button>);
    expect(document.activeElement).toBe(button);
  });

  it('disabled로 꺼졌다 켜져도 같다', () => {
    const { rerender } = render(<Button>저장</Button>);
    const button = screen.getByRole('button', { name: '저장' });
    button.focus();

    rerender(<Button disabled>저장</Button>);
    loseFocus();
    rerender(<Button>저장</Button>);

    expect(document.activeElement).toBe(button);
  });

  it('처리 중에 고객이 옮긴 포커스는 빼앗지 않는다', () => {
    const view = (loading: boolean) => (
      <>
        <input aria-label="이메일" />
        <Button loading={loading}>로그인</Button>
      </>
    );
    const { rerender } = render(view(false));
    const button = screen.getByRole('button', { name: '로그인' });
    button.focus();

    rerender(view(true));
    const input = screen.getByRole('textbox', { name: '이메일' });
    input.focus();
    rerender(view(false));

    expect(document.activeElement).toBe(input);
  });

  it('감싼 틀(대화상자)로 빠진 포커스는 버튼으로 되돌린다', () => {
    const view = (loading: boolean) => (
      <div role="dialog" aria-label="탈퇴" tabIndex={-1}>
        <Button loading={loading}>탈퇴하기</Button>
      </div>
    );
    const { rerender } = render(view(false));
    const button = screen.getByRole('button', { name: '탈퇴하기' });
    button.focus();

    rerender(view(true));
    screen.getByRole('dialog').focus();
    rerender(view(false));

    expect(document.activeElement).toBe(button);
  });

  it('포커스가 없던 버튼은 다시 켜져도 포커스를 가져가지 않는다', () => {
    const { rerender } = render(<Button>저장</Button>);
    const button = screen.getByRole('button', { name: '저장' });

    rerender(<Button loading>저장</Button>);
    rerender(<Button>저장</Button>);

    expect(document.activeElement).not.toBe(button);
  });

  it('밖에서 준 ref(객체 · 함수)도 버튼 요소를 받는다', () => {
    const objectRef = createRef<HTMLButtonElement>();
    const callbackRef = vi.fn();
    render(
      <>
        <Button ref={objectRef}>하나</Button>
        <Button ref={callbackRef}>둘</Button>
      </>,
    );

    expect(objectRef.current).toBe(
      screen.getByRole('button', { name: '하나' }),
    );
    expect(callbackRef).toHaveBeenCalledWith(
      screen.getByRole('button', { name: '둘' }),
    );
  });
});
