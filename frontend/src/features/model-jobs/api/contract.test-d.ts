import { describe, expectTypeOf, it } from 'vitest';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';
import type {
  ModelInterpretRequest,
  ModelJobAccepted,
  ModelJobCreateBody,
  ModelJobPreviewUrls,
  ModelJobProposedFields,
} from './contract';

// pnpm test가 실행하지 않고 TypeScript 타입 검사로 확인한다 (vitest typecheck).
// 결과 등록 · 미리보기(S15P31D110-175)는 FE가 먼저 형식을 제안해 만든 타입이라, BE 명세와 같은지 여기서 묶어 둔다
describe('자연어 3D 결과 등록 · 미리보기 응답 타입', () => {
  it('accept 응답이 FE 제안 형식과 같다', () => {
    expectTypeOf<
      ApiResponse<'/model-jobs/{jobId}/accept', 'post'>
    >().toEqualTypeOf<ModelJobAccepted>();
  });
  it('preview-url 응답이 FE 제안 형식과 같다', () => {
    expectTypeOf<
      ApiResponse<'/model-jobs/{jobId}/preview-url', 'get'>
    >().toEqualTypeOf<ModelJobPreviewUrls>();
  });
});

// 다 만든 결과를 원본으로 고치기(sourceJobId, 계약 8.2)는 S15P31D110-178로 BE 명세에 들어왔다
describe('자연어 3D 원본 작업 sourceJobId 타입', () => {
  it('해석 · 접수 요청이 FE가 보내는 sourceJobId를 받는다', () => {
    expectTypeOf<
      ModelInterpretRequest['sourceJobId']
    >().toEqualTypeOf<
      ApiRequestBody<'/model-jobs/interpret', 'post'>['sourceJobId']
    >();
    expectTypeOf<ModelJobCreateBody>().toExtend<
      ApiRequestBody<'/model-jobs', 'post'>
    >();
  });
  it('조회 응답이 FE 제안대로 sourceJobId를 돌려준다', () => {
    type Job = ApiResponse<'/model-jobs/{jobId}', 'get'>;
    expectTypeOf<Job['sourceJobId']>().toEqualTypeOf<string | null>();
    expectTypeOf<Job['sourceJobId']>().toExtend<
      ModelJobProposedFields['sourceJobId']
    >();
  });
});
