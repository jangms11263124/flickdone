import { z } from 'zod';
import { modelJobKind, modelJobStatus } from '../db/schema';
import { generativeSchema } from './model-jobs.schema';

/**
 * GPU 워커 내부 API 요청·응답 (docs/ai/213-nl3d-contract.md 6.1, docs/api.md 14.2).
 * 워커는 SSAFY GPU 서버(NAT 뒤)에서 서비스 토큰(`GPU_WORKER` 범위)으로 부른다
 */

const GPU_OUTPUT_NAMES = ['baked.glb', 'concept.png'] as const;
export type GpuOutputName = (typeof GPU_OUTPUT_NAMES)[number];
/** GPU 워커가 올리는 파일. 키는 `model-jobs/{jobId}/{attemptId}/{name}` (시도별로 섞이지 않게) */
export const GPU_OUTPUT_FILES = {
  'baked.glb': { contentType: 'model/gltf-binary', maxBytes: 100 * 1024 ** 2 },
  'concept.png': { contentType: 'image/png', maxBytes: 20 * 1024 ** 2 },
} as const satisfies Record<
  GpuOutputName,
  { contentType: string; maxBytes: number }
>;
const outputName = z.enum(GPU_OUTPUT_NAMES);

/** 화면 진행 문구용 GPU 단계 (계약 4.2) */
export const GPU_STAGES = [
  'DOWNLOADING_SOURCE',
  'RENDERING_SOURCE',
  'GENERATING_IMAGE',
  'EDITING_IMAGE',
  'REMOVING_BACKGROUND',
  'BUILDING_3D',
  'EDITING_3D',
  'BAKING',
  'UPLOADING_RESULT',
] as const;

const attemptId = z.uuid();

export const gpuClaimSchema = z.strictObject({
  workerId: z.string().min(1).max(64),
  /** 워커 GPU에 지금 올라와 있는 3D 모델. 같은 종류 작업을 먼저 받아 모델 교체(11~17초)를 줄인다 */
  loaded: z.enum(['TRELLIS', 'ALCHEMY']).nullable().optional(),
});

export const gpuClaimResponseSchema = z.strictObject({
  jobId: z.string(),
  attemptId: z.uuid(),
  leaseSeconds: z.int(),
  kind: z.enum(modelJobKind.enumValues),
  generative: generativeSchema,
  seed: z.int(),
  source: z
    .strictObject({
      format: z.enum(['STL', 'OBJ']),
      unit: z.enum(['MM', 'INCH']),
    })
    .nullable(),
});

export const gpuTransferUrlsSchema = z.strictObject({
  attemptId,
  /** 올릴 파일과 크기. 서명에 형식·크기를 고정하므로 파일을 만든 뒤 요청한다. 원본만 받을 때는 비운다 */
  upload: z
    .array(
      z.strictObject({
        name: outputName,
        sizeBytes: z.int().positive(),
      }),
    )
    .max(2)
    .default([]),
});

export const gpuTransferUrlsResponseSchema = z.strictObject({
  /** 형태 편집의 원본 GET. 생성이면 null */
  sourceGetUrl: z.string().nullable(),
  uploads: z.array(
    z.strictObject({
      name: outputName,
      url: z.string(),
      contentType: z.string(),
    }),
  ),
  expiresAt: z.iso.datetime(),
});

export const gpuHeartbeatSchema = z.strictObject({
  attemptId,
  stage: z.enum(GPU_STAGES).optional(),
});

export const gpuHeartbeatResponseSchema = z.strictObject({
  /** 늘어난 점유 기한. 취소됐으면 null */
  leaseUntil: z.iso.datetime().nullable(),
  /** 고객이 취소함: 다음 단계로 가기 전에 멈추고 결과를 올리지 않는다 */
  canceled: z.boolean(),
});

export const gpuCompleteSchema = z.strictObject({
  attemptId,
  seed: z.int().min(0),
  /** 형태 편집: 원본 가장 긴 변(mm) ÷ 정규화 길이. CPU 단계가 원본 크기로 되돌릴 때 쓴다 */
  mmPerUnit: z.number().positive().optional(),
  timingSeconds: z.record(z.string(), z.number().min(0)).optional(),
});

/** 워커가 보내는 실패. `transient`이면 시도가 남은 동안 다시 대기열로 돌린다 */
export const gpuFailSchema = z.strictObject({
  attemptId,
  code: z.enum([
    'GENERATION_FAILED',
    'SOURCE_UNREADABLE',
    'OUT_OF_MEMORY',
    'CUDA_ERROR',
  ]),
  message: z.string().max(500),
  transient: z.boolean(),
});

export const gpuJobStatusResponseSchema = z.strictObject({
  jobId: z.string(),
  status: z.enum(modelJobStatus.enumValues),
});

export type GpuClaim = z.infer<typeof gpuClaimSchema>;
export type GpuClaimResponse = z.infer<typeof gpuClaimResponseSchema>;
export type GpuTransferUrlsResponse = z.infer<
  typeof gpuTransferUrlsResponseSchema
>;
export type GpuJobStatusResponse = z.infer<typeof gpuJobStatusResponseSchema>;
