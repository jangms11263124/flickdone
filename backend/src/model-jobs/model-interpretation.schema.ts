import { z } from 'zod';
import { interpretationRequestSchema } from '../ai/nl3d-interpretation.types';

/**
 * `POST /model-jobs/interpret` 요청. AI 해석 요청 형식에 다 만든 내 작업을 원본으로 고치는 `sourceJobId`(178, 계약 8.2)를 더한다.
 * 원본 작업이면 `sourceFileId`는 null이고, 원본 크기는 그 작업의 결과 bbox(mm)다
 */
export const modelInterpretRequestSchema = interpretationRequestSchema
  .extend({
    sourceJobId: z.string().min(1).max(24).nullable().optional(),
    previousTexts: z
      .array(z.string().trim().min(1).max(500))
      .max(39)
      .optional(),
  })
  .superRefine((body, ctx) => {
    if (body.sourceFileId && body.sourceJobId)
      ctx.addIssue({
        code: 'custom',
        path: ['sourceJobId'],
        message: '원본 파일과 원본 작업 중 하나만 보냅니다',
      });
  });

/** 안전 검사·모델 호출·로그에는 이전 요청을 포함한 동일한 문맥을 사용한다. */
export function modelInterpretationText(
  command: z.infer<typeof modelInterpretRequestSchema>,
): string {
  return [...(command.previousTexts ?? []), command.text].join(' ');
}
