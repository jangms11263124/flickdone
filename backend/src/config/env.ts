import { z } from 'zod';
import { MODEL_CALL_LIMIT_MODES } from '../ai/model-call-limit';

// 하나만 빠지면 운영에서 조용히 503만 나므로 시작할 때 막는다
const STORAGE_REQUIRED = [
  'STORAGE_ENDPOINT',
  'STORAGE_BUCKET',
  'STORAGE_ACCESS_KEY',
  'STORAGE_SECRET_KEY',
] as const;
// 워커만 쓰는 환경에도 주소·키가 있을 수 있어, 발행기를 켜는 토픽 ID가 있을 때만 나머지를 요구한다
const PUBSUB_REQUIRED = [
  'PUBSUB_ENDPOINT',
  'PUBSUB_ACCESS_KEY',
  'PUBSUB_SECRET_KEY',
] as const;
/** 같은 컴퓨터 안에서만 오가는 주소 (로컬 Mailpit·Pub/Sub 에뮬레이터) */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
]);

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
    // 자연어 통계 조회(197) 전용 읽기 로그인. orinu_stats_reader 멤버만, 앱 계정 불가. 없으면 그 API만 503
    STATS_DATABASE_URL: z.url().optional(),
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
    // 견적서·주문서 PDF의 공급자 표기 (docs/api.md 7장 PDF 공통). 비우면 그 줄을 뺀다. 직인은 PNG·JPEG 파일 경로
    SUPPLIER_NAME: z.string().min(1).max(200).optional(),
    SUPPLIER_BUSINESS_NUMBER: z.string().min(1).max(40).optional(),
    SUPPLIER_ADDRESS: z.string().min(1).max(200).optional(),
    SUPPLIER_SEAL_IMAGE: z.string().min(1).max(1000).optional(),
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
    // 서명 URL에만 쓰는 버킷 이름. KakaoCloud는 서명 없는 CORS 사전 요청에서 프로젝트를 알 수 없어
    // `<프로젝트ID>:<버킷>`이 필요하지만, 서버의 조회·복사·삭제는 이 이름이면 NoSuchBucket. 비우면 STORAGE_BUCKET
    STORAGE_SIGNATURE_BUCKET: z.string().min(3).optional(),
    STORAGE_ACCESS_KEY: z.string().min(1).optional(),
    STORAGE_SECRET_KEY: z.string().min(1).optional(),
    // 고아 객체 정리 (docs/erd.md 3.14). 버킷을 이 DB와 대조해 기록 없는 객체를 지우므로, 버킷을 이 DB만 쓰는 배포에서만 1
    STORAGE_ORPHAN_CLEANUP: z.enum(['0', '1']).default('0'),
    // 분석 요청 발행 (docs/api.md 12.1). KakaoCloud Pub/Sub v2. 토픽 ID가 없으면 발행기를 켜지 않는다(로컬은 워커 --mode local).
    // 주소·키 이름은 Python 워커와 같고, 키는 그 토픽의 발행 권한이 있어야 한다
    PUBSUB_TOPIC_ID: z.string().min(1).optional(),
    PUBSUB_MODEL_JOB_TOPIC_ID: z.string().min(1).optional(),
    PUBSUB_ENDPOINT: z
      .url({ protocol: /^https?$/ })
      // 키가 평문으로 오가지 않게: http는 같은 PC의 에뮬레이터만. /v2/...는 코드가 붙인다
      .refine((url) => {
        // zod는 형식 오류 뒤에도 이 검사를 부른다. 형식 오류는 z.url이 이미 알린다
        if (!URL.canParse(url)) return true;
        const u = new URL(url);
        // 워커(config.py endpoint)와 같은 규칙: 계정·경로·쿼리 없는 기본 주소
        const bare =
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash &&
          u.pathname === '/';
        return (
          bare && (u.protocol === 'https:' || LOOPBACK_HOSTS.has(u.hostname))
        );
      }, '경로·계정·쿼리 없는 https 기본 주소여야 합니다 (http는 localhost·127.0.0.1·[::1]만)')
      .optional(),
    PUBSUB_ACCESS_KEY: z.string().min(1).optional(),
    PUBSUB_SECRET_KEY: z.string().min(1).optional(),
    QWEN_BASE_URL: z.url().optional(),
    QWEN_API_KEY: z.string().optional(),
    QWEN_MODEL: z.string().min(1).max(100).default('qwen3.8-27b'),
    AI_MVP_ENABLE_MODEL: z.enum(['0', '1']).default('0'),
    // DFM 설명(F2-04)만 따로 켜고 끈다. 주소·키·누적 상한은 위 QWEN_*·AI_* 값을 쓴다
    DFM_EXPLAIN_ENABLE_MODEL: z.enum(['0', '1']).default('0'),
    AI_MODEL_CALL_LIMIT_MODE: z
      .enum(MODEL_CALL_LIMIT_MODES)
      .default('cumulative'),
    AI_MVP_MAX_MODEL_CALLS: z.coerce.number().int().positive().default(80),
    AI_MVP_MODEL_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      // 사양서 2쪽+품목 4개 해석이 약 26초 걸려 25초에 끊겼다 (QA-001, 2026-11-12 Dev 실측)
      .default(60000),
    // 사양서 전사 한 번의 제한 시간(ms). 쪽 이미지가 여럿이라 해석보다 길다 (F1-04)
    AI_SPEC_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(300000)
      .default(120000),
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
    (env) =>
      env.PUBSUB_TOPIC_ID === undefined ||
      PUBSUB_REQUIRED.every((key) => env[key] !== undefined),
    {
      message: `PUBSUB_TOPIC_ID를 넣으면 ${PUBSUB_REQUIRED.join('·')}도 넣어야 합니다`,
      path: ['PUBSUB_TOPIC_ID'],
    },
  )
  .refine(
    (env) =>
      env.PUBSUB_MODEL_JOB_TOPIC_ID === undefined ||
      PUBSUB_REQUIRED.every((key) => env[key] !== undefined),
    {
      message: 'CPU 단계 토픽은 Pub/Sub 공통 연결 설정이 필요합니다',
      path: ['PUBSUB_MODEL_JOB_TOPIC_ID'],
    },
  )
  .refine(
    (env) =>
      env.PUBSUB_MODEL_JOB_TOPIC_ID === undefined ||
      env.PUBSUB_MODEL_JOB_TOPIC_ID !== env.PUBSUB_TOPIC_ID,
    {
      message: '형상 분석과 CPU 단계는 서로 다른 토픽을 사용해야 합니다',
      path: ['PUBSUB_MODEL_JOB_TOPIC_ID'],
    },
  )
  .refine(
    (env) => !env.STORAGE_PUBLIC_ENDPOINT || env.STORAGE_ENDPOINT !== undefined,
    {
      message:
        'STORAGE_PUBLIC_ENDPOINT는 STORAGE_ENDPOINT와 함께 넣어야 합니다',
      path: ['STORAGE_PUBLIC_ENDPOINT'],
    },
  )
  // 다른 버킷이면 브라우저는 A에 올리고 서버는 B를 조회해 업로드 완료가 늘 실패한다
  .refine(
    ({ STORAGE_SIGNATURE_BUCKET: signature, STORAGE_BUCKET: bucket }) =>
      !signature ||
      (bucket !== undefined &&
        (signature === bucket ||
          (signature.endsWith(`:${bucket}`) && !signature.startsWith(':')))),
    {
      message:
        'STORAGE_SIGNATURE_BUCKET은 STORAGE_BUCKET과 같거나 <프로젝트ID>:<STORAGE_BUCKET>이어야 합니다',
      path: ['STORAGE_SIGNATURE_BUCKET'],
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
