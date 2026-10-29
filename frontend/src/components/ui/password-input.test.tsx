// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Field } from './field';
import { PasswordInput } from './password-input';

afterEach(cleanup);

describe('PasswordInput', () => {
  it('보기 버튼으로 입력한 값을 보였다 숨기고, 켜짐은 aria-pressed로 알린다', () => {
    render(
      <Field label="비밀번호" error="비밀번호를 입력해주세요">
        <PasswordInput name="password" />
      </Field>,
    );
    const input = screen.getByLabelText('비밀번호');
    const toggle = screen.getByRole('button', { name: '비밀번호 보기' });

    expect(input.getAttribute('type')).toBe('password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    // Field가 정한 오류 연결은 그대로 붙는다
    expect(input.getAttribute('aria-invalid')).toBe('true');

    fireEvent.click(toggle);
    expect(input.getAttribute('type')).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle);
    expect(input.getAttribute('type')).toBe('password');
  });

  it('보이는 채로 폼을 제출하면 다시 숨겨 브라우저가 비밀번호 칸으로 알아보게 한다', () => {
    let typeAtSubmit: string | null = null;
    render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          typeAtSubmit = screen.getByLabelText('비밀번호').getAttribute('type');
        }}
      >
        <PasswordInput aria-label="비밀번호" />
        <button type="submit">제출</button>
      </form>,
    );

    fireEvent.click(screen.getByRole('button', { name: '비밀번호 보기' }));
    expect(screen.getByLabelText('비밀번호').getAttribute('type')).toBe('text');

    fireEvent.click(screen.getByRole('button', { name: '제출' }));
    expect(typeAtSubmit).toBe('password');
  });

  it('입력을 막으면 보기 버튼도 막는다', () => {
    render(<PasswordInput aria-label="비밀번호" disabled />);

    expect(
      screen.getByRole('button', { name: '비밀번호 보기' }),
    ).toHaveProperty('disabled', true);
  });
});
