import { passwordResetLink, passwordResetMail } from './account-tokens';

const ORIGIN = 'https://flickdone.example';

describe('비밀번호 재설정 메일 링크', () => {
  it('고객 계정은 고객 재설정 화면으로 간다', () => {
    expect(passwordResetLink(ORIGIN, 'CUSTOMER', 'tok')).toBe(
      `${ORIGIN}/password-reset?token=tok`,
    );
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s 계정은 관리자 쪽 재설정 화면으로 간다',
    (role) => {
      expect(passwordResetLink(ORIGIN, role, 'tok')).toBe(
        `${ORIGIN}/backoffice/password-reset?token=tok`,
      );
    },
  );

  it('토큰은 주소에 넣을 수 있게 인코딩한다', () => {
    const link = passwordResetLink(ORIGIN, 'ADMIN', 'a+b/c=');
    expect(new URL(link).searchParams.get('token')).toBe('a+b/c=');
  });

  it('메일 본문 마지막 줄에 역할에 맞는 링크를 싣는다', () => {
    const mail = passwordResetMail(
      ORIGIN,
      'op@example.invalid',
      'OPERATOR',
      't',
    );
    expect(mail.to).toBe('op@example.invalid');
    expect(mail.text.split('\n').at(-1)).toBe(
      `${ORIGIN}/backoffice/password-reset?token=t`,
    );
  });
});
