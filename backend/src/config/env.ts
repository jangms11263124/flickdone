import { z } from 'zod';

/**
 * 환경변수 스키마. 키 이름은 루트 .env.example과 같게 유지한다.
 * 값은 코드·문서·대화에 적지 않는다 (AGENTS.md 보안).
 */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url(),
  // 인증 비밀 키. 여기서 JWT 서명·식별자 해시·신뢰 기기 서명 키를 용도별로 나눠 만든다 (auth/auth-crypto.ts)
  JWT_SECRET: z.string().min(32),
  // 리버스 프록시 홉 수. 0이면 X-Forwarded-For를 믿지 않음(직접 접속 IP). 배포 구성에 맞춰 인프라가 정함
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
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
});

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
