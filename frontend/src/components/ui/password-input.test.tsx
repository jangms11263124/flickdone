// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Field } from './field';
import { PasswordInput } from './password-input';

afterEach(cleanup);

describe('PasswordInput', () => {
  it('버튼 이름은 누르면 할 일이다: 가려져 있으면 보기, 보이면 숨기기', () => {
    render(
      <Field label="비밀번호" error="비밀번호를 입력해주세요">
        <PasswordInput name="password" />
      </Field>,
    );
    const input = screen.getByLabelText('비밀번호');

    expect(input.getAttribute('type')).toBe('password');
    // Field가 정한 오류 연결은 그대로 붙는다
    expect(input.getAttribute('aria-invalid')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: '비밀번호 보기' }));
    expect(input.getAttribute('type')).toBe('text');

    const hide = screen.getByRole('button', { name: '비밀번호 숨기기' });
    // 이름이 상태를 알려 주므로 켜짐 표시는 두지 않는다
    expect(hide.hasAttribute('aria-pressed')).toBe(false);
    fireEvent.click(hide);
    expect(input.getAttribute('type')).toBe('password');
  });

  it('한 화면의 두 칸은 버튼 이름으로 구분하고, 버튼이 바꾸는 입력을 잇는다', () => {
    render(
      <>
        <Field label="비밀번호">
          <PasswordInput name="password" />
        </Field>
        <Field label="비밀번호 확인">
          <PasswordInput
            name="passwordConfirm"
            toggleName="다시 입력한 비밀번호"
          />
        </Field>
      </>,
    );
    const confirmToggle = screen.getByRole('button', {
      name: '다시 입력한 비밀번호 보기',
    });
    const confirmInput = document.querySelector('input[name=passwordConfirm]');

    expect(screen.getByRole('button', { name: '비밀번호 보기' })).toBeTruthy();
    expect(confirmToggle.getAttribute('aria-controls')).toBe(confirmInput?.id);

    fireEvent.click(confirmToggle);
    expect(confirmInput?.getAttribute('type')).toBe('text');
    expect(
      document.querySelector('input[name=password]')?.getAttribute('type'),
    ).toBe('password');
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
