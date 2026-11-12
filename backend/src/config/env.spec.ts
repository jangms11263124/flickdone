import { validateEnv } from './env';

const DB_URL = 'postgres://user:pass@localhost:5432/orinu';
const JWT_SECRET = 'x'.repeat(32);

describe('validateEnv', () => {
  it('누적 제한은 기본 적용하며 해제는 명시적인 모드로만 허용한다', () => {
    const base = { DATABASE_URL: DB_URL, JWT_SECRET };
    expect(validateEnv(base).AI_MODEL_CALL_LIMIT_MODE).toBe('cumulative');
    expect(
      validateEnv({ ...base, NODE_ENV: 'production' }).AI_MODEL_CALL_LIMIT_MODE,
    ).toBe('cumulative');
    expect(
      validateEnv({ ...base, AI_MODEL_CALL_LIMIT_MODE: 'unlimited' })
        .AI_MODEL_CALL_LIMIT_MODE,
    ).toBe('unlimited');
    expect(
      validateEnv({ ...base, AI_MODEL_CALL_LIMIT_MODE: '' })
        .AI_MODEL_CALL_LIMIT_MODE,
    ).toBe('cumulative');
    expect(() =>
      validateEnv({ ...base, AI_MODEL_CALL_LIMIT_MODE: 'unlimted' }),
    ).toThrow(/AI_MODEL_CALL_LIMIT_MODE/);
  });
  it.each(['0', '-1', '1.5', 'Infinity', 'NaN'])(
    '제한 해제 모드여도 유효하지 않은 상한 %s는 허용하지 않는다',
    (value) => {
      expect(() =>
        validateEnv({
          DATABASE_URL: DB_URL,
          JWT_SECRET,
          AI_MODEL_CALL_LIMIT_MODE: 'unlimited',
          AI_MVP_MAX_MODEL_CALLS: value,
        }),
      ).toThrow(/AI_MVP_MAX_MODEL_CALLS/);
    },
  );
  it('CPU 토픽은 공통 인증을 요구하며 형상 분석 토픽과 분리한다', () => {
    const base = {
      DATABASE_URL: DB_URL,
      JWT_SECRET,
      PUBSUB_MODEL_JOB_TOPIC_ID: 'cpu',
    };
    expect(() => validateEnv(base)).toThrow(/CPU 단계 토픽/);
    const connection = {
      PUBSUB_ENDPOINT: 'https://queue.example.invalid',
      PUBSUB_ACCESS_KEY: 'test',
      PUBSUB_SECRET_KEY: 'test',
    };
    expect(
      validateEnv({ ...base, ...connection }).PUBSUB_MODEL_JOB_TOPIC_ID,
    ).toBe('cpu');
    expect(() =>
      validateEnv({ ...base, ...connection, PUBSUB_TOPIC_ID: 'cpu' }),
    ).toThrow(/서로 다른 토픽/);
  });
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

  it('저장소 설정 넷은 모두 있거나 모두 없어야 한다 (하나만 빠지면 시작 실패)', () => {
    const storage = {
      STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
      STORAGE_BUCKET: 'files',
      STORAGE_ACCESS_KEY: 'key',
      STORAGE_SECRET_KEY: 'secret',
    };
    const base = { DATABASE_URL: DB_URL, JWT_SECRET };
    expect(validateEnv(base).STORAGE_ENDPOINT).toBeUndefined();
    expect(validateEnv({ ...base, ...storage }).STORAGE_REGION).toBe(
      'us-east-1',
    );
    expect(() =>
      validateEnv({ ...base, ...storage, STORAGE_SECRET_KEY: '' }),
    ).toThrow(/모두 넣거나 모두 비워야/);
    expect(() =>
      validateEnv({
        ...base,
        STORAGE_PUBLIC_ENDPOINT: 'http://localhost:9000',
      }),
    ).toThrow(/STORAGE_ENDPOINT와 함께/);
  });

  it('서명 버킷은 STORAGE_BUCKET과 같거나 <프로젝트ID>:<STORAGE_BUCKET>만 (다른 버킷이면 시작 실패)', () => {
    const base = {
      DATABASE_URL: DB_URL,
      JWT_SECRET,
      STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
      STORAGE_BUCKET: 'files',
      STORAGE_ACCESS_KEY: 'key',
      STORAGE_SECRET_KEY: 'secret',
    };
    for (const ok of ['', 'files', 'project-1:files'])
      expect(() =>
        validateEnv({ ...base, STORAGE_SIGNATURE_BUCKET: ok }),
      ).not.toThrow();
    for (const bad of ['other', 'project-1:other', ':files', 'xfiles'])
      expect(() =>
        validateEnv({ ...base, STORAGE_SIGNATURE_BUCKET: bad }),
      ).toThrow(/STORAGE_SIGNATURE_BUCKET/);
    expect(() =>
      validateEnv({
        DATABASE_URL: DB_URL,
        JWT_SECRET,
        STORAGE_SIGNATURE_BUCKET: 'project-1:files',
      }),
    ).toThrow(/STORAGE_SIGNATURE_BUCKET/);
  });

  it('저장소 주소는 http(s)만, 리전은 소문자·숫자·하이픈만 (첫 호출 전에 막는다)', () => {
    const base = {
      DATABASE_URL: DB_URL,
      JWT_SECRET,
      STORAGE_BUCKET: 'files',
      STORAGE_ACCESS_KEY: 'key',
      STORAGE_SECRET_KEY: 'secret',
    };
    expect(() =>
      validateEnv({ ...base, STORAGE_ENDPOINT: 'minio:9000' }),
    ).toThrow(/STORAGE_ENDPOINT/);
    expect(() =>
      validateEnv({
        ...base,
        STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
        STORAGE_REGION: 'kr_central_2',
      }),
    ).toThrow(/STORAGE_REGION/);
    expect(
      validateEnv({
        ...base,
        STORAGE_ENDPOINT: 'https://objectstorage.kr-central-2.kakaocloud.com',
        STORAGE_REGION: 'kr-central-2',
      }).STORAGE_REGION,
    ).toBe('kr-central-2');
  });

  it('PUBSUB_TOPIC_ID가 있으면 주소·키 둘이 모두 있어야 한다 (워커만 쓰는 주소·키는 토픽 없이 허용)', () => {
    const base = { DATABASE_URL: DB_URL, JWT_SECRET };
    const pubsub = {
      PUBSUB_ENDPOINT: 'https://pub-sub.kr-central-2.kakaocloud.com',
      PUBSUB_ACCESS_KEY: 'key',
      PUBSUB_SECRET_KEY: 'secret',
    };
    expect(validateEnv({ ...base, ...pubsub }).PUBSUB_TOPIC_ID).toBeUndefined();
    expect(
      validateEnv({ ...base, ...pubsub, PUBSUB_TOPIC_ID: 'topic' })
        .PUBSUB_TOPIC_ID,
    ).toBe('topic');
    for (const key of Object.keys(pubsub))
      expect(() =>
        validateEnv({
          ...base,
          ...pubsub,
          PUBSUB_TOPIC_ID: 'topic',
          [key]: '',
        }),
      ).toThrow(/PUBSUB_TOPIC_ID/);
  });

  it('PUBSUB_ENDPOINT는 https만, http는 같은 PC 주소만', () => {
    const base = { DATABASE_URL: DB_URL, JWT_SECRET };
    for (const endpoint of [
      'https://pub-sub.example.com',
      'http://localhost:8085',
      'http://127.0.0.1:8085',
      'http://[::1]:8085',
    ])
      expect(validateEnv({ ...base, PUBSUB_ENDPOINT: endpoint })).toBeTruthy();
    for (const endpoint of [
      'http://pub-sub.example.com',
      'http://10.0.0.5:8085',
      'ftp://localhost',
      'pub-sub.example.com',
      // 워커와 같이 계정·경로·쿼리 없는 기본 주소만
      'https://user:pass@pub-sub.example.com',
      'https://pub-sub.example.com/v2',
      'https://pub-sub.example.com/?a=1',
      'https://pub-sub.example.com/#a',
    ])
      expect(() => validateEnv({ ...base, PUBSUB_ENDPOINT: endpoint })).toThrow(
        /PUBSUB_ENDPOINT/,
      );
  });
});
