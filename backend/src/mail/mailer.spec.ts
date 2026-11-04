import { requiresTls } from './mailer';

describe('requiresTls', () => {
  it('루프백(로컬 Mailpit)만 평문을 허용한다', () => {
    expect(requiresTls('smtp://127.0.0.1:1025')).toBe(false);
    expect(requiresTls('smtp://localhost:1025')).toBe(false);
    expect(requiresTls('smtp://[::1]:1025')).toBe(false);
  });

  it('그 밖의 서버는 TLS를 강제한다 (루프백처럼 보이는 이름 포함)', () => {
    expect(requiresTls('smtp://smtp.example.com:587')).toBe(true);
    expect(requiresTls('smtps://smtp.example.com:465')).toBe(true);
    expect(requiresTls('smtp://127.0.0.1.example.com:25')).toBe(true);
    expect(requiresTls('smtp://mail:1025')).toBe(true);
  });
});
