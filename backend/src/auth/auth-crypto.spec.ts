import { uuidv7 } from '../common/uuid';
import {
  AuthKeys,
  hashPassword,
  normalizeEmail,
  publicId,
  verifyPassword,
} from './auth-crypto';

describe('비밀번호 해시 (scrypt)', () => {
  it('맞는 비밀번호만 통과하고, 같은 비밀번호도 매번 다른 해시', async () => {
    const a = await hashPassword('correct horse');
    const b = await hashPassword('correct horse');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
    await expect(verifyPassword('correct horse', a)).resolves.toBe(true);
    await expect(verifyPassword('wrong horse', a)).resolves.toBe(false);
  });

  it('형식이 깨진 저장값은 실패로 본다', async () => {
    await expect(verifyPassword('x', 'not-a-hash')).resolves.toBe(false);
  });
});

describe('식별자', () => {
  it('이메일은 공백 제거 + 소문자', () => {
    expect(normalizeEmail('  Kim@Example.COM ')).toBe('kim@example.com');
  });

  it('publicId는 접두사 + 영숫자 10자', () => {
    expect(publicId('usr')).toMatch(/^usr_[0-9A-Za-z]{10}$/);
  });

  it('UUIDv7은 버전·변형 비트가 맞고 시간순으로 정렬된다', () => {
    const first = uuidv7(1_700_000_000_000);
    const later = uuidv7(1_700_000_000_001);
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(first < later).toBe(true);
  });
});

describe('용도별 키 (AuthKeys)', () => {
  const keys = new AuthKeys('x'.repeat(32));

  it('같은 비밀 키에서도 용도마다 다른 값', () => {
    expect(keys.subjectHash('192.0.2.1')).not.toBe(keys.jwt);
    expect(keys.subjectHash('192.0.2.1')).toBe(keys.subjectHash('192.0.2.1'));
  });

  it('신뢰 기기 서명은 계정·tokenVersion이 바뀌면 달라진다', () => {
    const sig = keys.deviceSignature('dev1', 'usr_a', 0);
    expect(keys.deviceSignature('dev1', 'usr_b', 0)).not.toBe(sig);
    expect(keys.deviceSignature('dev1', 'usr_a', 1)).not.toBe(sig);
    expect(
      new AuthKeys('y'.repeat(32)).deviceSignature('dev1', 'usr_a', 0),
    ).not.toBe(sig);
  });
});
