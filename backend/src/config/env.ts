import { z } from 'zod';

// 하나만 빠지면 운영에서 조용히 503만 나므로 시작할 때 막는다
const STORAGE_REQUIRED = [
  'STORAGE_ENDPOINT',
  'STORAGE_BUCKET',
  'STORAGE_ACCESS_KEY',
  'STORAGE_SECRET_KEY',
] as const;

/**
 * 환경변수 스키마. 키 이름은 루트 .env.example과 같게 유지한다.
 * 값은 코드·문서·대화에 적지 않는다 (AGENTS.md 보안).
 */
export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    REVIEW_BUSINESS_START_HOUR: z.coerce
      .number()
      .int()
      .min(0)
      .max(23)
      .default(9),
    REVIEW_BUSINESS_END_HOUR: z.coerce
      .number()
      .int()
      .min(1)
      .max(24)
      .default(18),
    DATABASE_URL: z.url(),
    // 인증 비밀 키. 여기서 JWT 서명·식별자 해시·신뢰 기기 서명 키를 용도별로 나눠 만든다 (auth/auth-crypto.ts)
    JWT_SECRET: z.string().min(32),
    // 리버스 프록시 홉 수. 0이면 X-Forwarded-For를 믿지 않음(직접 접속 IP). 배포 구성에 맞춰 인프라가 정함
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    // 메일 링크에 넣을 프론트 주소. 운영은 인프라가 실제 도메인으로 정함
    APP_ORIGIN: z.url().default('http://localhost:3001'),
    // 예: smtp://127.0.0.1:1025 (로컬 Mailpit). 없으면 메일을 보내지 않고 경고만 남김
    SMTP_URL: z.url().optional(),
    MAIL_FROM: z
      .string()
      .min(1)
      .default('flickdone <no-reply@flickdone.local>'),
    // S3 호환 파일 저장소 (docs/erd.md 1.4). 로컬은 compose의 MinIO, 운영은 KakaoCloud Object Storage.
    // 넷 다 비우면 앱은 뜨고 저장소를 쓰는 요청만 503 STORAGE_UNAVAILABLE
    // z.url()만으로는 http:// 없는 minio:9000도 통과해 첫 호출에서야 실패한다
    STORAGE_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
    // 브라우저가 서명 URL로 접속할 주소. 서버와 저장소가 같은 Docker 망에 있을 때만 다르다. 비우면 STORAGE_ENDPOINT
    STORAGE_PUBLIC_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
    STORAGE_REGION: z
      .string()
      .regex(/^[a-z0-9-]+$/)
      .default('us-east-1'),
    STORAGE_BUCKET: z.string().min(3).optional(),
    STORAGE_ACCESS_KEY: z.string().min(1).optional(),
    STORAGE_SECRET_KEY: z.string().min(1).optional(),
    QWEN_BASE_URL: z.url().optional(),
    QWEN_API_KEY: z.string().optional(),
    QWEN_MODEL: z.string().min(1).max(100).default('qwen3.8-27b'),
    AI_MVP_ENABLE_MODEL: z.enum(['0', '1']).default('0'),
    AI_MVP_MAX_MODEL_CALLS: z.coerce.number().int().positive().default(80),
    AI_MVP_MODEL_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(25000),
  })
  .refine(
    (env) => env.REVIEW_BUSINESS_START_HOUR < env.REVIEW_BUSINESS_END_HOUR,
    {
      message: '영업 시작 시각은 종료 시각보다 앞서야 합니다',
      path: ['REVIEW_BUSINESS_END_HOUR'],
    },
  )
  .refine(
    (env) =>
      new Set(STORAGE_REQUIRED.map((key) => env[key] === undefined)).size === 1,
    {
      message: `${STORAGE_REQUIRED.join('·')}는 모두 넣거나 모두 비워야 합니다`,
      path: ['STORAGE_ENDPOINT'],
    },
  )
  .refine(
    (env) => !env.STORAGE_PUBLIC_ENDPOINT || env.STORAGE_ENDPOINT !== undefined,
    {
      message:
        'STORAGE_PUBLIC_ENDPOINT는 STORAGE_ENDPOINT와 함께 넣어야 합니다',
      path: ['STORAGE_PUBLIC_ENDPOINT'],
    },
  );

export type Env = z.infer<typeof envSchema>;

/** `.env.example`을 복사하면 `KEY=`처럼 빈 값이 남으므로 빈 문자열은 "없음"으로 본다 */
function dropEmpty(config: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(config).filter(([, v]) => v !== ''));
}

export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(dropEmpty(config));
  if (!result.success) {
    const problems = result.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join(', ');
    throw new Error(`환경변수 검증 실패 — ${problems}`);
  }
  return result.data;
}
