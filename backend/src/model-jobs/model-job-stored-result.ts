import { z } from 'zod';
import type { modelJobs } from '../db/schema';

type ModelJob = typeof modelJobs.$inferSelect;

/**
 * CPU 워커가 저장한 결과 파일 (계약 7.1, `nl3d_worker/execution.py`). 저장소 키가 있어 고객 응답에는 쓰지 않는다
 * (공개 형식은 model-jobs.schema의 modelJobResultSchema)
 */
const storedResultSchema = z.object({
  files: z.array(
    z.object({
      name: z.string(),
      role: z.string(),
      key: z.string().min(1),
      sizeBytes: z.int().positive(),
    }),
  ),
  mesh: z
    .object({
      bboxMm: z.object({
        x: z.number().positive(),
        y: z.number().positive(),
        z: z.number().positive(),
      }),
    })
    .optional(),
});
/** GPU 단계 결과 (gpu-jobs.service complete). 생성·형태 편집만 있다 */
const storedGpuOutputSchema = z.object({
  files: z.record(
    z.string(),
    z.object({ key: z.string().min(1), sizeBytes: z.int() }),
  ),
});

export type StoredResultFile = z.infer<
  typeof storedResultSchema
>['files'][number];

/** 저장된 결과에서 역할의 파일. 없거나 형식이 틀리면 null (부른 쪽이 410 MODEL_JOB_RESULT_GONE) */
export function storedResultFile(
  job: Pick<ModelJob, 'result'>,
  role: 'PRINT' | 'PREVIEW',
): StoredResultFile | null {
  const parsed = storedResultSchema.safeParse(job.result);
  return parsed.success
    ? (parsed.data.files.find((entry) => entry.role === role) ?? null)
    : null;
}

/** 저장된 결과의 mm 크기(CPU 단계 측정). 없거나 형식이 틀리면 null */
export function storedResultBbox(job: Pick<ModelJob, 'result'>) {
  const parsed = storedResultSchema.safeParse(job.result);
  return parsed.success ? (parsed.data.mesh?.bboxMm ?? null) : null;
}

/** GPU 단계 파일 키 (baked.glb·concept.png). 정밀 편집은 GPU 단계가 없어 null */
export function storedGpuFileKey(
  job: Pick<ModelJob, 'gpuOutput'>,
  name: 'baked.glb' | 'concept.png',
): string | null {
  const parsed = storedGpuOutputSchema.safeParse(job.gpuOutput);
  return parsed.success ? (parsed.data.files[name]?.key ?? null) : null;
}
