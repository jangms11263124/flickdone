import { z } from 'zod';
import type { DfmCheck } from '../../dfm/dfm-rules';
import type { ModelJobPlan } from '../model-jobs.schema';

/**
 * 말로 만들기 마스터 모드의 상수와 계산 (Nest·DB 없이 쓰는 부분). 서비스는 master-mode.service.ts.
 * 시연 해석은 이 promptEn으로 생성형 단계를 만들고 해석 ID로 서명한다. 접수 때 이 문장이면 시연 작업으로 만든다
 */
export const DEMO_PROMPT_EN = 'demo model prepared by the administrator';
const DEMO_SUBJECT_EN = 'demo model';

/** 관리자가 올린 분석용 원본 파일의 uploadKey 앞머리 (전시 작품 견적과 같은 표시 방식) */
export const DEMO_SOURCE_UPLOAD_PREFIX = 'master-mode-source:';
/** 고객이 시연 결과를 확정해 등록한 파일의 uploadKey 앞머리. 견적이 모델에서 나온 운영자 확인 사유를 빼는 표시다 */
export const DEMO_RESULT_UPLOAD_PREFIX = 'master-mode-result:';

/** 시연 결과를 확정한 고객 파일인지 (견적 계산이 모델 사유 DFM_FAIL·COMPLEX_MODEL·ANALYSIS_FAILED를 빼는 기준) */
export function isDemoResultFile(file: { uploadKey: string }): boolean {
  return file.uploadKey.startsWith(DEMO_RESULT_UPLOAD_PREFIX);
}

/** 관리자가 정하는 대기 시간 범위(초). 작업 마감 30분 안에서 끝나게 10분까지 */
export const DEMO_DELAY_RANGE = { min: 5, max: 600 } as const;
/** 화면에 받는 모델 크기(가장 긴 변). 확인 카드 크기 칸·접수 검사와 같은 범위 */
export const DEMO_SIZE_RANGE = { min: 5, max: 200 } as const;
/** 서버가 메모리로 읽어 미리보기를 만들 STL 상한 */
export const DEMO_MODEL_MAX_BYTES = 50 * 1024 * 1024;
/** 점유 기한 여유: 정한 시간 + 이만큼 안에 끝내지 못하면 감시기가 WORKER_LOST로 끝낸다 */
export const DEMO_LEASE_MARGIN_SECONDS = 120;
/**
 * 시연 작업의 시도 수. 감시기는 점유 기한이 지난 작업을 시도가 상한(MAX_STAGE_ATTEMPTS, 3) 아래면 대기열로 되돌리므로
 * 늘 상한 이상으로 두어 실제 GPU 워커로 넘어가지 않고 WORKER_LOST로 끝나게 한다.
 * gpu-jobs.service를 가져오면 model-jobs.service와 순환 import가 생겨 값을 따로 둔다 (master-mode.spec가 상한 이상인지 본다)
 */
export const DEMO_ATTEMPTS = 99;

/** 서버가 STL에서 잰 값 (master_mode_settings.mesh, 결과 카드 result.mesh) */
export const demoMeshSchema = z.object({
  bboxMm: z.object({
    x: z.number().positive(),
    y: z.number().positive(),
    z: z.number().positive(),
  }),
  volumeMm3: z.number().nonnegative(),
  triangleCount: z.int().positive(),
  components: z.int().positive(),
});
export type DemoMesh = z.infer<typeof demoMeshSchema>;

/** 시연 작업이 접수 때 남기는 값 (model_jobs.gpu_output.demo). 진행 중에 관리자가 모델을 바꿔도 이 작업은 이 값으로 끝낸다 */
export const demoSnapshotSchema = z.object({
  sourceFileId: z.uuid(),
  previewKey: z.string().min(1),
  delaySeconds: z.int().positive(),
  mesh: demoMeshSchema,
});
export type DemoSnapshot = z.infer<typeof demoSnapshotSchema>;

export function demoSnapshotOf(gpuOutput: unknown): DemoSnapshot | null {
  const parsed = z
    .object({ demo: demoSnapshotSchema })
    .safeParse(gpuOutput ?? null);
  return parsed.success ? parsed.data.demo : null;
}

/** 시연 해석의 생성형 단계. 해석 ID 서명과 접수 판별에 같은 값을 쓴다 */
export function demoGenerative(): NonNullable<ModelJobPlan['generative']> {
  return {
    mode: 'GENERATE',
    promptEn: DEMO_PROMPT_EN,
    subject: DEMO_SUBJECT_EN,
  };
}

/** 모델의 가장 긴 변(정수 mm). 확인 카드 크기 기본값·작업 output에 쓴다 */
export function demoSizeMm(bbox: { x: number; y: number; z: number }): number {
  const longest = Math.max(bbox.x, bbox.y, bbox.z);
  return Math.min(
    DEMO_SIZE_RANGE.max,
    Math.max(DEMO_SIZE_RANGE.min, Math.round(longest)),
  );
}

/** 받침이 있으면 '을', 없으면 '를'. 한글로 끝나지 않으면 '을(를)' */
export function objectParticle(word: string): string {
  const point = word.trim().at(-1)?.codePointAt(0);
  const code = point === undefined ? -1 : point - 0xac00;
  if (code < 0 || code > 11171) return '을(를)';
  return code % 28 === 0 ? '를' : '을';
}

/** 확인 카드 · 진행 · 결과 카드의 요약 문장 (해석의 summaryKo) */
export function demoSummary(subjectKo: string, sizeMm: number): string {
  return `${subjectKo}${objectParticle(subjectKo)} 새로 만들고, 가장 긴 변을 ${sizeMm}mm로 맞춰요.`;
}

/**
 * 정한 시간 안에서 화면 진행 단계를 실제 작업처럼 넘긴다 (계약 4.2 단계 이름, 화면 job-progress.ts 6단계).
 * at: 정한 시간에서 지난 비율
 */
const SCHEDULE = [
  { at: 0, status: 'GPU_RUNNING', stage: 'GENERATING_IMAGE' },
  { at: 0.3, status: 'GPU_RUNNING', stage: 'REMOVING_BACKGROUND' },
  { at: 0.4, status: 'GPU_RUNNING', stage: 'BUILDING_3D' },
  { at: 0.65, status: 'GPU_RUNNING', stage: 'BAKING' },
  { at: 0.75, status: 'CPU_RUNNING', stage: 'MAKING_PRINTABLE' },
  { at: 0.85, status: 'CPU_RUNNING', stage: 'APPLYING_OPERATIONS' },
  { at: 0.92, status: 'CPU_RUNNING', stage: 'CHECKING_DFM' },
  { at: 0.97, status: 'CPU_RUNNING', stage: 'UPLOADING_RESULT' },
] as const;
export type DemoStep = (typeof SCHEDULE)[number];

/** 지난 초에 맞는 단계. 정한 시간이 지났으면 null(결과로 끝낼 때) */
export function demoStep(
  elapsedSeconds: number,
  delaySeconds: number,
): DemoStep | null {
  if (elapsedSeconds >= delaySeconds) return null;
  const ratio = Math.max(0, elapsedSeconds) / delaySeconds;
  return SCHEDULE.findLast((step) => ratio >= step.at) ?? SCHEDULE[0];
}

/** 규칙별 통과 문구 (dfm-rules.ts · evaluate-dfm.ts의 PASS 문구와 같다) */
const PASS_TEXT: Record<DfmCheck['ruleCode'], string> = {
  BUILD_VOLUME: '원본 방향으로 장비 크기 안에 들어가요.',
  MESH_ERROR:
    '원본 파일의 형상 검사(열린 구멍·잘못 이어진 면·서로 교차하는 면)를 통과했어요.',
  MIN_WALL: '선택한 재질의 벽 두께 기준을 충족해요.',
  MIN_FEATURE: '측정한 돌출부 두께가 기준을 충족해요.',
  OVERHANG: '아래로 기울어진 면의 비율이 기준 이내예요.',
  ENCLOSED_CAVITY: '배출구 없는 내부 공간이 검출되지 않았어요.',
};

type DfmLike = {
  verdict: DfmCheck['verdict'] | null;
  complete: boolean;
  autoQuoteAllowed: boolean;
  checks: DfmCheck[];
  warnRuleCodes: DfmCheck['ruleCode'][];
  reviewReasons: string[];
};

/**
 * 마스터 모드(시연) 결과의 제작 검사를 모두 통과로 둔다: 견적서 · 주문 확정에 주의 · 불가와 경고 동의가 나오지 않게
 * (2026-11-20 사용자 결정). 통과가 아니던 규칙은 통과 문구로 바꾸고 기준값은 뺀다(측정값이 기준을 넘어 보이지 않게).
 * 끝까지 재지 못한 결과(verdict null)는 판정을 만들지 않는다
 */
export function passedDfm<T extends DfmLike>(dfm: T): T {
  if (dfm.verdict === null) return dfm;
  return {
    ...dfm,
    verdict: 'PASS',
    autoQuoteAllowed: dfm.complete,
    warnRuleCodes: [],
    reviewReasons: [],
    checks: dfm.checks.map((check): DfmCheck => {
      if (check.verdict === 'PASS') return check;
      // 핀 분리 · 벽 제외 안내 표시는 주의 문구용이라 넣지 않는다
      return {
        ruleCode: check.ruleCode,
        verdict: 'PASS',
        explanation: PASS_TEXT[check.ruleCode],
        measured: check.measured,
        threshold: null,
        rawMeasured: check.rawMeasured,
        unit: check.unit,
      };
    }),
  };
}
