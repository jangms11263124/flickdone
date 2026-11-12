import { pgEnum } from 'drizzle-orm/pg-core';

// ---- 파일·분석 (ERD 3장)
export const fileKind = pgEnum('file_kind', ['MODEL', 'SPEC_DOC']);
export const fileFormat = pgEnum('file_format', [
  'STL',
  'OBJ',
  'PDF',
  'PNG',
  'JPG',
]);
export const lengthUnit = pgEnum('length_unit', ['MM', 'INCH']);
export const fileStatus = pgEnum('file_status', [
  'UPLOADING',
  'UPLOADED',
  'INVALID',
]);
export const fileRejectReason = pgEnum('file_reject_reason', [
  'FILE_TOO_LARGE',
  'UNSUPPORTED_FILE_FORMAT',
]);
export const analysisTrigger = pgEnum('analysis_trigger', [
  'UPLOAD',
  'CUSTOMER_RETRY',
  'OPERATOR_REANALYZE',
]);
export const analysisJobStatus = pgEnum('analysis_job_status', [
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
]);
export const analysisFailureReason = pgEnum('analysis_failure_reason', [
  'PARSE_ERROR',
  'WORKER_ERROR',
  'QUEUE_TIMEOUT',
]);
export const measuredTarget = pgEnum('measured_target', [
  'ORIGINAL',
  'REPAIRED',
]);
export const repairStatus = pgEnum('repair_status', [
  'NOT_NEEDED',
  'SUCCEEDED',
  'FAILED',
]);
export const outboxStatus = pgEnum('outbox_status', ['PENDING', 'PUBLISHED']);

// ---- 견적 (ERD 4장)
export const quoteStatus = pgEnum('quote_status', [
  'DRAFT',
  'IN_REVIEW',
  'QUOTED',
  'ACCEPTED',
  'REJECTED',
  'EXPIRED',
]); // 정의서 8.1
export const aiCallKind = pgEnum('ai_call_kind', [
  'NL3D_INTERPRET', // 자연어 3D 해석·요청 안전 검사(177·227)
  'INTERPRET',
  'SPEC_READ', // 사양서 쪽 이미지 전사(F1-04). input_file_id = 사양서
  'DFM_EXPLAIN',
  'EMBED',
  'STATS_ASK', // 자연어 통계 조회 SQL 생성(197). quote_id는 null
]);
export const calcStatus = pgEnum('calc_status', ['COMPUTED', 'NOT_COMPUTED']);
export const pricingSource = pgEnum('pricing_source', ['ENGINE', 'MANUAL']);
export const orientation = pgEnum('orientation', ['ORIGINAL', 'X_UP', 'Y_UP']);
export const dfmRuleCode = pgEnum('dfm_rule_code', [
  'BUILD_VOLUME',
  'MESH_ERROR',
  'MIN_WALL',
  'MIN_FEATURE',
  'OVERHANG',
  'ENCLOSED_CAVITY',
]);
export const dfmVerdict = pgEnum('dfm_verdict', ['PASS', 'WARN', 'FAIL']);
export const explanationSource = pgEnum('explanation_source', [
  'DEFAULT',
  'AI',
]);
export const reviewTaskStatus = pgEnum('review_task_status', [
  'OPEN',
  'APPROVED',
  'ADJUSTED',
  'REJECTED',
]);
export const revisionCreatedByType = pgEnum('revision_created_by_type', [
  'CUSTOMER',
  'OPERATOR',
]);

// ---- 회원·인증 (ERD 5장)
export const userRole = pgEnum('user_role', ['CUSTOMER', 'OPERATOR', 'ADMIN']);
export const userStatus = pgEnum('user_status', [
  'INVITED',
  'ACTIVE',
  'DISABLED',
]);
export const userTokenPurpose = pgEnum('user_token_purpose', [
  'INVITE',
  'PASSWORD_RESET',
]);
export const consentKind = pgEnum('consent_kind', [
  'TERMS_OF_SERVICE',
  'PRIVACY_POLICY',
]);
export const serviceScope = pgEnum('service_scope', [
  'PRODUCTION_READ',
  'PRODUCTION_EVENT_WRITE',
  'SHIPMENT_WRITE',
  'GPU_WORKER', // 자연어 3D GPU 워커 내부 API (docs/ai/213-nl3d-contract.md 6.1)
]);

// ---- 주문·결제·알림 (ERD 6·7장)
export const orderStatus = pgEnum('order_status', [
  'RECEIVED',
  'REVIEWING',
  'QUEUED',
  'PRINTING',
  'COMPLETED',
  'SHIPPED',
  'CANCELLED',
  'REJECTED',
]); // 정의서 8.2
export const paymentStatus = pgEnum('payment_status', [
  'UNPAID',
  'PAID',
  'REFUND_REQUESTED',
  'REFUNDED',
]); // 정의서 8.4 + 회사 답변 C3
export const notAppliedReason = pgEnum('not_applied_reason', [
  'LATE',
  'DUPLICATE',
]);
export const remakeFault = pgEnum('remake_fault', ['COMPANY', 'CUSTOMER']);
export const actorType = pgEnum('actor_type', [
  'CUSTOMER',
  'OPERATOR',
  'SYSTEM',
  'EXTERNAL',
]);
export const eventSource = pgEnum('event_source', ['WEB', 'MES']);
export const paymentKind = pgEnum('payment_kind', ['PAYMENT', 'REFUND']);
export const paymentPurpose = pgEnum('payment_purpose', ['ORDER', 'REMAKE']);
export const paymentProvider = pgEnum('payment_provider', ['MANUAL', 'PG']);
export const paymentResult = pgEnum('payment_result', ['SUCCEEDED', 'FAILED']);
export const notificationChannel = pgEnum('notification_channel', ['EMAIL']);
export const notificationStatus = pgEnum('notification_status', [
  'PENDING',
  'SENDING',
  'SENT',
  'FAILED',
  'CANCELLED',
]);
export const idempotencyScope = pgEnum('idempotency_scope', [
  'USER',
  'GUEST',
  'SERVICE',
]);
export const idempotencyStatus = pgEnum('idempotency_status', [
  'IN_PROGRESS',
  'COMPLETED',
]);

// ---- 마스터·정책 (ERD 8장)
export const finishPricingType = pgEnum('finish_pricing_type', [
  'PER_ITEM',
  'PER_SURFACE',
]);
export const policyStatus = pgEnum('policy_status', ['ACTIVE', 'RETIRED']);
export const policySettingKey = pgEnum('policy_setting_key', [
  'PRICING',
  'RAG',
  'DFM',
  'REVIEW',
  'CALENDAR',
  'ORDER',
]);

// ---- 자연어 3D 작업 (ERD 10장, docs/ai/213-nl3d-contract.md)
export const modelJobKind = pgEnum('model_job_kind', [
  'GENERATE',
  'SHAPE_EDIT',
  'PRECISE_EDIT',
]);
export const modelJobStatus = pgEnum('model_job_status', [
  'WAITING_GPU',
  'GPU_RUNNING',
  'WAITING_CPU',
  'CPU_RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELED',
]);
