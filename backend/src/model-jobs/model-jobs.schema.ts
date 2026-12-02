import { z } from 'zod';
import { modelJobKind, modelJobStatus } from '../db/schema';
import { hasForbiddenFileNameChar } from '../files/files.schema';

/**
 * 자연어 3D 작업 요청·응답 (docs/api.md 14장, docs/ai/213-nl3d-contract.md).
 * 계획 검증 범위는 계약 5.4와 같다. CPU 단계(AI/nl3d_cpu/plan.py)도 같은 규칙으로 다시 검사한다.
 */
const face = z.enum(['TOP', 'BOTTOM', 'FRONT', 'BACK', 'LEFT', 'RIGHT']);
const between = (min: number, max: number) => z.number().min(min).max(max);

const resize = z.strictObject({
  op: z.literal('RESIZE'),
  axis: z.enum(['X', 'Y', 'Z', 'LONGEST']),
  targetMm: between(1, 210),
  keepProportions: z.boolean().optional(),
});
const hole = z
  .strictObject({
    op: z.literal('HOLE'),
    face: face.optional(),
    diameterMm: between(0.8, 50),
    depthMm: between(0.5, 210).optional(),
    through: z.boolean().optional(),
    offsetMm: z
      .strictObject({ u: z.number().optional(), v: z.number().optional() })
      .optional(),
  })
  .refine((op) => (op.through === true) !== (op.depthMm !== undefined), {
    message: 'depthMm와 through 중 하나만 있어야 합니다',
    path: ['depthMm'],
  });
const keyringLoop = z.strictObject({
  op: z.literal('KEYRING_LOOP'),
  face: face.optional(),
  holeDiameterMm: between(2, 10).optional(),
  bandThicknessMm: between(1, 5).optional(),
});
/** 키링 구멍: 자리와 종류(아이핀 막힌 구멍 · 납작하면 3mm 관통)는 CPU 단계가 고른다 (S15P31D110-371) */
const keyringHole = z.strictObject({ op: z.literal('KEYRING_HOLE') });
export const operationSchema = z.union([
  resize,
  hole,
  keyringLoop,
  keyringHole,
]);

const promptEn = z
  .string()
  .trim()
  .refine(
    (text) => {
      const words = text.split(/\s+/).filter(Boolean).length;
      return words >= 4 && words <= 80;
    },
    { message: '영어 4~80단어여야 합니다' },
  );
/** 생성 결과에서 원래 뚫린 면 (놓인 방향 기준, S15P31D110-311) */
export const OPENING_FACES = ['TOP', 'BOTTOM', 'SIDE'] as const;
/** 형태 편집에서 고치는 쪽 (놓인 방향 기준). GPU가 그 쪽이 보이게 원본을 그린다 (11/16) */
export const EDIT_SIDES = ['FRONT', 'BACK', 'SIDE', 'TOP'] as const;
/**
 * 형태 편집 경로 (11/16, 51번): ALCHEMY는 원본 3D를 조건으로 고쳐 원본을 지키고, REDRAW는 고친 그림에서
 * 3D를 새로 만들어 원본에 묶이지 않는다(전체 수정·자세 변경)
 */
export const EDIT_ROUTES = ['ALCHEMY', 'REDRAW'] as const;
export const generativeSchema = z
  .strictObject({
    mode: z.enum(['GENERATE', 'SHAPE_EDIT']),
    promptEn,
    subject: z.string().max(200).optional(),
    openings: z
      .array(z.enum(OPENING_FACES))
      .max(OPENING_FACES.length)
      .refine((faces) => new Set(faces).size === faces.length, {
        message: '같은 면을 두 번 쓸 수 없습니다',
      })
      .optional()
      .describe(
        '생성(GENERATE)에서 원래 뚫린 면. 닫힌 물체는 []. 없으면(이전 해석) CPU가 아래로만 열린 빈 곳을 채우고, []면 어느 쪽이든 채운다',
      ),
    editSide: z
      .enum(EDIT_SIDES)
      .optional()
      .describe(
        '형태 편집(SHAPE_EDIT)에서 고치는 쪽. GPU가 원본을 그 쪽이 보이는 방향에서 그려 그림 편집에 넘긴다. 없으면 앞쪽 비스듬한 기본 방향',
      ),
    editRoute: z
      .enum(EDIT_ROUTES)
      .optional()
      .describe(
        '형태 편집(SHAPE_EDIT) 경로. ALCHEMY(없을 때 기본): 원본 3D를 지키며 덧붙이기·빼기·일부 바꾸기. REDRAW: 고친 그림에서 새로 만들어 종류 바꾸기·자세 바꾸기',
      ),
  })
  .refine((g) => g.mode === 'GENERATE' || g.openings === undefined, {
    message: '열린 면(openings)은 새로 만들 때만 씁니다',
    path: ['openings'],
  })
  .refine((g) => g.mode === 'SHAPE_EDIT' || g.editSide === undefined, {
    message: '고치는 쪽(editSide)은 형태 편집에만 씁니다',
    path: ['editSide'],
  })
  .refine((g) => g.mode === 'SHAPE_EDIT' || g.editRoute === undefined, {
    message: '편집 경로(editRoute)는 형태 편집에만 씁니다',
    path: ['editRoute'],
  });

export const planSchema = z
  .strictObject({
    generative: generativeSchema.nullable(),
    operations: z.array(operationSchema).max(5).default([]),
  })
  .refine((plan) => plan.generative !== null || plan.operations.length > 0, {
    message: '생성형 단계가 없으면 연산이 1개 이상 필요합니다',
    path: ['operations'],
  });
export type ModelJobPlan = z.infer<typeof planSchema>;

export const modelJobCreateSchema = z
  .strictObject({
    plan: planSchema,
    sourceFileId: z.string().min(1).max(24).nullable().optional(),
    // 다 만든 내 작업의 결과를 원본으로 고친다 (178, 계약 8.2). 원본 파일과 둘 중 하나만
    sourceJobId: z.string().min(1).max(24).nullable().optional(),
    interpretationId: z.string().min(1).max(64).optional(),
    output: z
      .strictObject({
        maxDimensionMm: between(5, 200).optional(),
        minWallMm: between(0.4, 2).optional(),
      })
      .default({}),
  })
  .superRefine((body, ctx) => {
    const generate = body.plan.generative?.mode === 'GENERATE';
    if (generate && body.sourceFileId)
      ctx.addIssue({
        code: 'custom',
        path: ['sourceFileId'],
        message: '새로 만들 때는 원본 파일을 보내지 않습니다',
      });
    if (generate && body.sourceJobId)
      ctx.addIssue({
        code: 'custom',
        path: ['sourceJobId'],
        message: '새로 만들 때는 원본 작업을 보내지 않습니다',
      });
    if (body.sourceFileId && body.sourceJobId)
      ctx.addIssue({
        code: 'custom',
        path: ['sourceJobId'],
        message: '원본 파일과 원본 작업 중 하나만 보냅니다',
      });
    if (!generate && !body.sourceFileId && !body.sourceJobId)
      ctx.addIssue({
        code: 'custom',
        path: ['sourceFileId'],
        message: '편집할 원본 파일이 필요합니다',
      });
    if (generate && body.output.maxDimensionMm === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['output', 'maxDimensionMm'],
        message: '새로 만들 때는 크기(5~200mm)가 필요합니다',
      });
  });
export type ModelJobCreate = z.infer<typeof modelJobCreateSchema>;

/** 계획에서 작업 종류를 정한다: 생성형 단계 모드, 없으면 정밀 편집 */
export function modelJobKindOf(plan: ModelJobPlan): ModelJobKind {
  return plan.generative?.mode ?? 'PRECISE_EDIT';
}
export type ModelJobKind = (typeof modelJobKind.enumValues)[number];

const dfmCheckSchema = z.object({
  ruleCode: z.string(),
  verdict: z.enum(['PASS', 'WARN', 'FAIL', 'UNMEASURED']),
  measured: z.unknown().optional(),
  threshold: z.number().optional(),
  autoFixed: z.boolean().optional(),
  note: z.string().optional(),
  /**
   * MIN_WALL 안내: 벽 두께는 기준을 넘지만 뾰족한 끝 · 접힌 모서리의 짧은 관측을 측정에서 뺐다
   * (견적 dfm-rules.ts checkMinWallNotice와 같은 뜻, 동의 불필요). 화면은 '얇은 부분'으로 보이지 않는다
   */
  // 모르는 값이 와도 결과 전체를 숨기지 않고 이 항목만 버린다(publicResult가 safeParse 실패면 결과를 숨긴다)
  wallNotice: z.enum(['EXCLUDED_SHORT']).optional().catch(undefined),
});
/** 고객에게 보이는 결과. 저장소 키·로컬 경로·내부 보고서는 빼고 계약 7.1의 공개 항목만 */
export const modelJobResultSchema = z.object({
  files: z.array(
    z.object({
      name: z.string(),
      role: z.enum(['PRINT', 'PREVIEW', 'CONCEPT_IMAGE']),
      contentType: z.string(),
      sizeBytes: z.int(),
    }),
  ),
  mesh: z.object({
    bboxMm: z.object({ x: z.number(), y: z.number(), z: z.number() }),
    volumeMm3: z.number(),
    triangleCount: z.int(),
    isWatertight: z.boolean(),
    components: z.int(),
  }),
  dfmPreview: z.object({
    verdict: z.enum(['PASS', 'WARN', 'FAIL']),
    unmeasured: z.array(z.string()),
    checks: z.array(dfmCheckSchema),
  }),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
});
/**
 * 실패의 공개 상세 (계약 7.2). 아는 키만 내보낸다: `reason`(QUEUE: GPU를 쓰기 전에 마감이 지남),
 * `fields`(PLAN_INVALID에서 어긴 계획 위치, `400 VALIDATION_FAILED`와 같은 모양), `operationIndex`(OPERATION_FAILED의 연산 순서)
 */
export const failureDetailsSchema = z.object({
  reason: z.enum(['QUEUE']).optional(),
  fields: z
    .array(z.object({ path: z.string(), reason: z.string() }))
    .optional(),
  operationIndex: z.int().nonnegative().optional(),
});
export type ModelJobFailureDetails = z.infer<typeof failureDetailsSchema>;
export const modelJobFailureSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
  details: failureDetailsSchema.default({}),
});

export const modelJobResponseSchema = z.strictObject({
  jobId: z.string(),
  kind: z.enum(modelJobKind.enumValues),
  status: z.enum(modelJobStatus.enumValues),
  stage: z.string().nullable(),
  plan: planSchema,
  output: z.object({
    maxDimensionMm: z.number().optional(),
    minWallMm: z.number(),
  }),
  sourceFileId: z.string().nullable(),
  // 다 만든 결과를 고친 작업이면 그 원본 작업 (178, 계약 8.2). 화면의 '다시 만들기'·놓친 접수 되찾기에 쓴다
  sourceJobId: z.string().nullable(),
  result: modelJobResultSchema.nullable(),
  failure: modelJobFailureSchema.nullable(),
  resultFileId: z.string().nullable(),
  // WAITING_GPU일 때 내 앞에서 GPU를 쓸 작업 수(실행 중 + 먼저 접수된 대기). 그 밖의 상태는 null
  queueAhead: z.int().nonnegative().nullable(),
  createdAt: z.iso.datetime(),
  // 워커가 처음 점유한 시각(생성·형태 편집은 GPU, 정밀 편집은 CPU). 다시 점유해도 바뀌지 않는다
  startedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type ModelJobResponse = z.infer<typeof modelJobResponseSchema>;

// 파일 이름 바꾸기(PATCH /files/{fileId})와 같이 쓰려고 files.schema로 옮겼다. 기존 import는 그대로 둔다
export { hasForbiddenFileNameChar };

/** 결과 파일 이름 줄기 상한. 서버가 붙이는 "_수정"까지 이 안에 든다 */
export const RESULT_STEM_MAX = 100;
const STL_SUFFIX = /\.stl$/i;

/** `POST /model-jobs/{jobId}/accept` 요청 (S15P31D110-289). 본문 없이 보내도 된다 */
export const modelJobAcceptSchema = z.strictObject({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(RESULT_STEM_MAX + '.stl'.length)
    // 끝의 .stl을 먼저 떼고 줄기를 본다: ".stl"만 보내면 400, 줄기 100자 + .stl은 통과
    .transform((value) => value.replace(STL_SUFFIX, '').trim())
    .pipe(
      z
        .string()
        .min(1, '확장자 말고 이름이 있어야 합니다')
        .max(RESULT_STEM_MAX)
        .refine(
          (value) => !hasForbiddenFileNameChar(value),
          '파일 이름에 쓸 수 없는 글자가 있습니다',
        ),
    )
    .optional()
    .describe(
      '등록할 파일 이름(예: 해석의 한국어 대상 이름 "아기 고양이 피규어"). 끝의 .stl은 있어도 없어도 되고 서버가 붙인다(.stl을 뺀 이름 1~100자). 생략하면 서버가 정한다: 원본을 고친 결과면 "{원본 이름}_수정", 생성이면 계획의 대상 이름(subject), 둘 다 없으면 작업 번호',
    ),
});
export type ModelJobAcceptCommand = z.infer<typeof modelJobAcceptSchema>;

/** `POST /model-jobs/{jobId}/accept` 응답: 등록한 MODEL 파일 (견적 품목에 넣는다) */
export const modelJobAcceptedSchema = z.strictObject({ fileId: z.string() });
export type ModelJobAccepted = z.infer<typeof modelJobAcceptedSchema>;

/**
 * `GET /model-jobs/{jobId}/preview-url` 응답 (계약 8장). 서명 GET URL은 5분짜리다.
 * 정밀 편집은 GPU 단계가 없어 그림(concept.png)이 null이다. 색 있는 모양(baked.glb)은 화면이 쓰지 않고
 * 형상을 그대로 담고 있어 주지 않는다 (S15P31D110-452)
 */
export const modelJobPreviewUrlsSchema = z.strictObject({
  previewGlbUrl: z.string(),
  conceptImageUrl: z.string().nullable(),
  expiresAt: z.iso.datetime(),
});
export type ModelJobPreviewUrls = z.infer<typeof modelJobPreviewUrlsSchema>;
