import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';

/** 비밀번호 해시: Node 내장 scrypt. 메모리 32MB(N=2^15, r=8) — 로그인 동시 요청에도 서버가 버틸 수준 */
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;
const KEY_LENGTH = 64;

function scryptAsync(
  password: string,
  salt: Buffer,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, KEY_LENGTH, options, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

/** `scrypt$N$r$p$salt$hash` (base64url) */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT);
  return [
    'scrypt',
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$');
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const key = await scryptAsync(password, Buffer.from(salt, 'base64url'), {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** 계정이 없을 때도 같은 시간이 걸리도록 비교할 해시 (ERD 5.4) */
let dummyHash: Promise<string> | undefined;
export function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  return dummyHash;
}

/** 이메일 정규화 (ERD 5.2): 앞뒤 공백 제거 + 소문자 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

/** DB에는 토큰 원문 대신 이 해시만 저장한다 */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const PUBLIC_ID_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** 외부에 보이는 식별자. 예: `usr_8Kd2xQ0aZp` */
export function publicId(prefix: string, length = 10): string {
  // 256 % 62 편향은 무시할 수준이지만 버려서 없앤다
  let out = '';
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < 248 && out.length < length) out += PUBLIC_ID_ALPHABET[b % 62];
    }
  }
  return `${prefix}_${out}`;
}

/**
 * JWT_SECRET 하나에서 용도별 키를 나눈다 (HMAC 기반 키 분리). 한 키가 다른 용도로 쓰이지 않게 한다.
 */
export class AuthKeys {
  readonly jwt: string;
  private readonly subject: Buffer;
  private readonly device: Buffer;
  private readonly interpretation: Buffer;

  constructor(secret: string) {
    const derive = (label: string) =>
      createHmac('sha256', secret).update(`orinu:${label}`).digest();
    this.jwt = derive('jwt').toString('hex');
    this.subject = derive('subject');
    this.device = derive('device');
    this.interpretation = derive('nl3d-interpretation');
  }

  /** 자연어 3D 해석 ID 서명 (model-jobs/interpretation-id.ts) */
  interpretationSignature(value: string): string {
    return createHmac('sha256', this.interpretation)
      .update(value)
      .digest('base64url');
  }

  /** IP·이메일 같은 식별자를 원문 없이 키로 쓸 때 (ERD 1장: 서버 비밀 키 HMAC) */
  subjectHash(value: string): string {
    return createHmac('sha256', this.subject).update(value).digest('hex');
  }

  /** 신뢰 기기 쿠키 서명: 기기 id + 계정 publicId + tokenVersion (ERD 5.5) */
  deviceSignature(
    deviceId: string,
    userPublicId: string,
    tokenVersion: number,
  ): string {
    return createHmac('sha256', this.device)
      .update(`${deviceId}.${userPublicId}.${tokenVersion}`)
      .digest('base64url');
  }
}

/** 문자열 두 개를 시간 일정하게 비교 */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
