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
