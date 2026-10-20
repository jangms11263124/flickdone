import { validateEnv } from './env';

const DB_URL = 'postgres://user:pass@localhost:5432/orinu';
const JWT_SECRET = 'x'.repeat(32);

describe('validateEnv', () => {
  it('필수 값이 있으면 기본값을 채워 돌려준다', () => {
    const env = validateEnv({ DATABASE_URL: DB_URL, JWT_SECRET });
    expect(env.PORT).toBe(3000);
    expect(env.NODE_ENV).toBe('development');
  });

  it('PORT는 숫자로 바꾼다', () => {
    const env = validateEnv({ DATABASE_URL: DB_URL, JWT_SECRET, PORT: '4000' });
    expect(env.PORT).toBe(4000);
  });

  it('DATABASE_URL이 없으면 어떤 키가 문제인지 알려 주며 실패한다', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
  });

  it('JWT_SECRET은 필수이고 32자 이상이어야 한다', () => {
    expect(() => validateEnv({ DATABASE_URL: DB_URL })).toThrow(/JWT_SECRET/);
    expect(() =>
      validateEnv({ DATABASE_URL: DB_URL, JWT_SECRET: 'short' }),
    ).toThrow(/JWT_SECRET/);
  });

  it('.env.example을 복사한 빈 값(KEY=)은 없는 것으로 본다', () => {
    expect(() => validateEnv({ DATABASE_URL: '', PORT: '' })).toThrow(
      /DATABASE_URL/,
    );
    const env = validateEnv({ DATABASE_URL: DB_URL, JWT_SECRET, PORT: '' });
    expect(env.PORT).toBe(3000);
  });
});
