import { z } from 'zod';
import { analysisJobStatus } from '../../db/schema';
import { DEMO_DELAY_RANGE, DEMO_MODEL_MAX_BYTES } from './master-mode';

/** 관리자 화면의 마스터 모드 설정 변경 (보낸 값만). 켜기는 모델 · 이름 · 고객이 다 있어야 한다 */
export const demoSettingsPatchSchema = z.strictObject({
  enabled: z.boolean().optional(),
  delaySeconds: z
    .int()
    .min(DEMO_DELAY_RANGE.min)
    .max(DEMO_DELAY_RANGE.max)
    .optional()
    .describe(
      `결과를 띄우기까지 기다릴 초 (${DEMO_DELAY_RANGE.min}~${DEMO_DELAY_RANGE.max})`,
    ),
  subjectKo: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe(
      '확인 카드 · 요약 · 모델 칩 · 등록 파일 이름에 보일 이름 (예: 자동차)',
    ),
  customerEmails: z
    .array(z.email().trim().toLowerCase())
    .max(20)
    .optional()
    .describe('시연 결과를 받을 고객 계정 이메일. 고객 계정만'),
  dfmCheckEnabled: z
    .boolean()
    .optional()
    .describe(
      '견적 DFM 검증. false면 모든 고객의 새 견적 계산에서 제작 검사 6개를 PASS로 보인다. 마스터 모드 켜짐과 따로 바꾼다',
    ),
});
export type DemoSettingsPatch = z.infer<typeof demoSettingsPatchSchema>;

export const demoModelUrlRequestSchema = z.strictObject({
  sizeBytes: z.int().positive().max(DEMO_MODEL_MAX_BYTES),
});

export const demoModelUrlResponseSchema = z.strictObject({
  uploadKey: z.string().describe('PUT 뒤 complete에 그대로 보낸다'),
  uploadUrl: z.string(),
  contentType: z.string().describe('PUT에 그대로 쓸 Content-Type'),
  expiresAt: z.iso.datetime(),
});

export const demoModelCompleteSchema = z.strictObject({
  uploadKey: z.string().regex(/^master-mode\/[0-9a-f]{32}\.stl$/),
  fileName: z.string().trim().min(1).max(255),
});

const blocker = z
  .enum([
    'NO_MODEL',
    'ANALYZING',
    'ANALYSIS_OUTDATED',
    'ANALYSIS_FAILED',
    'NO_NAME',
    'NO_CUSTOMERS',
  ])
  .describe(
    'NO_MODEL 모델 없음 · ANALYZING 형상 분석 중 · ANALYSIS_OUTDATED 옛 분석기 버전 결과뿐이라 다시 분석 필요 · ANALYSIS_FAILED 분석 결과를 쓸 수 없음 · NO_NAME 이름 없음 · NO_CUSTOMERS 고객 없음',
  );

export const demoSettingsResponseSchema = z.strictObject({
  enabled: z.boolean(),
  dfmCheckEnabled: z
    .boolean()
    .describe(
      '견적 DFM 검증 켜짐. false면 새 견적의 제작 검사를 모두 PASS로 보인다',
    ),
  delaySeconds: z.int(),
  subjectKo: z.string().nullable(),
  customers: z.array(
    z.strictObject({ email: z.string(), name: z.string().nullable() }),
  ),
  model: z
    .strictObject({
      fileName: z.string().nullable(),
      bboxMm: z.strictObject({ x: z.number(), y: z.number(), z: z.number() }),
      triangleCount: z.int(),
      analysisStatus: z.enum(analysisJobStatus.enumValues).nullable(),
    })
    .nullable(),
  blockers: z
    .array(blocker)
    .describe('켤 수 없는 까닭. 비어 있으면 켤 수 있다'),
  updatedAt: z.iso.datetime().nullable(),
});
export type DemoSettingsResponse = z.infer<typeof demoSettingsResponseSchema>;

/** 백오피스 배너용 DFM 검증 상태 (운영자 · 관리자) */
export const dfmCheckStatusSchema = z.strictObject({
  dfmCheckEnabled: z.boolean(),
  updatedAt: z.iso
    .datetime()
    .nullable()
    .describe('마스터 모드 설정을 마지막으로 바꾼 시각. 바꾼 적이 없으면 null'),
});
export type DfmCheckStatus = z.infer<typeof dfmCheckStatusSchema>;
