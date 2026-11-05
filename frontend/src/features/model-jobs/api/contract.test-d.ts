import { describe, expectTypeOf, it } from 'vitest';
import type { ApiResponse } from '@/shared/types/api';
import type { ModelJobAccepted, ModelJobPreviewUrls } from './contract';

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
