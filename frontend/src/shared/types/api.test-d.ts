import { describe, expectTypeOf, it } from 'vitest';
import type {
  ApiMethodOf,
  ApiPath,
  ApiQuery,
  ApiRequestBody,
  ApiResponse,
  OperationResponse,
  UnsupportedResponse,
} from './api';
import type { operations } from './api-schema';

type ChangeStatusResponses =
  operations['OrdersController_changeStatus']['responses'];

// 지금 명세에는 200·201·202·204를 함께 가진 연산·JSON이 아닌 응답이 없어 가상의 연산으로 확인한다
type Json<T> = {
  headers: Record<string, unknown>;
  content: { 'application/json': T };
};
type NoBody = { headers: Record<string, unknown>; content?: never };
type FakeOperation = {
  responses: {
    200: Json<{ updated: true }>;
    201: Json<{ created: true }>;
    202: NoBody;
    204: NoBody;
    400: Json<{ error: { code: string } }>;
  };
};
type FakePdfOperation = {
  responses: {
    200: {
      headers: Record<string, unknown>;
      content: { 'application/pdf': string };
    };
  };
};

// pnpm test가 실행하지 않고 TypeScript 타입 검사로 확인한다 (vitest typecheck).
// 백엔드 명세가 바뀌어 FE가 기대하는 모양과 어긋나면 테스트가 실패한다
describe('API 타입 도우미', () => {
  it('GPU claim 원본 단위가 MM 또는 INCH로 생성된다', () => {
    type Claim = Exclude<ApiResponse<'/internal/gpu/jobs/claim', 'post'>, void>;
    expectTypeOf<NonNullable<Claim['source']>['unit']>().toEqualTypeOf<
      'MM' | 'INCH'
    >();
  });
  it('경로는 /api/v1을 뺀 명세 경로', () => {
    expectTypeOf<'/me'>().toExtend<ApiPath>();
    expectTypeOf<'/quotes/{quoteNo}'>().toExtend<ApiPath>();
    expectTypeOf<'/api/v1/me'>().not.toExtend<ApiPath>();
  });

  it('메서드는 그 경로에 명세가 있는 것만 쓸 수 있다', () => {
    expectTypeOf<ApiMethodOf<'/me'>>().toEqualTypeOf<
      'get' | 'patch' | 'delete'
    >();
    expectTypeOf<ApiMethodOf<'/quotes/{quoteNo}'>>().toEqualTypeOf<
      'get' | 'patch' | 'delete'
    >();

    // @ts-expect-error /me에는 POST가 없다
    type NoPostOnMe = ApiResponse<'/me', 'post'>;
    // @ts-expect-error /quotes/{quoteNo}에는 POST가 없다
    type NoPostOnQuote = ApiRequestBody<'/quotes/{quoteNo}', 'post'>;
    // @ts-expect-error /me에는 PUT이 없다
    type NoPutOnMe = ApiQuery<'/me', 'put'>;
    expectTypeOf<NoPostOnMe>().toBeNever();
    expectTypeOf<NoPostOnQuote>().toBeNever();
    expectTypeOf<NoPutOnMe>().toBeNever();
  });

  it('성공 응답 본문: JSON 본문, 204는 void', () => {
    expectTypeOf<
      ApiResponse<'/quotes/{quoteNo}', 'delete'>
    >().toEqualTypeOf<void>();
    expectTypeOf<
      ApiResponse<'/quotes/{quoteNo}/items/{itemNo}', 'delete'>
    >().toEqualTypeOf<
      ApiResponse<'/quotes/{quoteNo}/items/{itemNo}', 'patch'>
    >();
    expectTypeOf<ApiResponse<'/me', 'get'>['role']>().toEqualTypeOf<
      'CUSTOMER' | 'OPERATOR' | 'ADMIN'
    >();
    expectTypeOf<ApiResponse<'/me', 'get'>['name']>().toEqualTypeOf<
      string | null
    >();
    expectTypeOf<ApiResponse<'/auth/refresh', 'post'>>().toEqualTypeOf<{
      accessToken: string;
      expiresIn: number;
    }>();
    expectTypeOf<ApiResponse<'/auth/logout', 'post'>>().toEqualTypeOf<void>();
    expectTypeOf<ApiResponse<'/me', 'delete'>>().toEqualTypeOf<void>();
  });

  it('2xx를 모두 합친다: JSON은 그 타입, 204는 void, 그 밖은 UnsupportedResponse', () => {
    expectTypeOf<OperationResponse<FakeOperation>>().toEqualTypeOf<
      { updated: true } | { created: true } | UnsupportedResponse | void
    >();
    expectTypeOf<
      OperationResponse<FakePdfOperation>
    >().toEqualTypeOf<UnsupportedResponse>();
    expectTypeOf<OperationResponse<never>>().toBeNever();
  });

  // 지금은 200(기록만)·201(적용) 본문 스키마가 같아 하나로 보이지만, 달라지면 두 타입이 합쳐진다
  it('실제 명세: status-events POST는 200·201 본문을 합친다', () => {
    expectTypeOf<
      ApiResponse<'/orders/{orderNo}/status-events', 'post'>
    >().toEqualTypeOf<
      | ChangeStatusResponses[200]['content']['application/json']
      | ChangeStatusResponses[201]['content']['application/json']
    >();
  });

  it('요청 본문·쿼리 (없으면 never)', () => {
    expectTypeOf<ApiRequestBody<'/auth/login', 'post'>>().toEqualTypeOf<{
      email: string;
      password: string;
      rememberMe?: boolean;
    }>();
    expectTypeOf<ApiRequestBody<'/me', 'get'>>().toBeNever();
    expectTypeOf<ApiRequestBody<'/me', 'delete'>>().toEqualTypeOf<{
      password: string;
    }>();
    expectTypeOf<ApiQuery<'/me', 'get'>>().toBeNever();
  });

  it('전액 수동 환불의 요청·응답을 생성 타입으로 사용한다', () => {
    type RefundPath = '/orders/{orderNo}/payments/refund-complete';
    type RefundRequest = ApiRequestBody<RefundPath, 'post'>;
    type RefundResponse = ApiResponse<RefundPath, 'post'>;
    expectTypeOf<RefundRequest>().toEqualTypeOf<{
      amountKrw: number;
      method: string;
      refundedAt: string;
      memo?: string;
    }>();
    expectTypeOf<RefundResponse['paymentStatus']>().toEqualTypeOf<'REFUNDED'>();
    expectTypeOf<RefundResponse['refundedAt']>().toEqualTypeOf<string>();
    expectTypeOf<RefundResponse['confirmedAt']>().toEqualTypeOf<string>();
  });

  it('쿼리: 견적 검토 큐 목록은 page·status·문자열 reason을 받는다', () => {
    type ReviewTaskQuery = ApiQuery<'/admin/review-tasks', 'get'>;
    expectTypeOf<ReviewTaskQuery['page']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<ReviewTaskQuery['reason']>().toEqualTypeOf<
      string | undefined
    >();
    expectTypeOf<ReviewTaskQuery['status']>().toEqualTypeOf<
      'OPEN' | 'APPROVED' | 'ADJUSTED' | 'REJECTED' | undefined
    >();
  });

  it('자동 견적 미리보기·확정 응답을 unknown 없이 사용한다', () => {
    type Preview = ApiResponse<'/quotes/{quoteNo}/estimate', 'post'>;
    type Finalized = ApiResponse<'/quotes/{quoteNo}/finalize', 'post'>;
    type Command = ApiRequestBody<'/quotes/{quoteNo}/estimate', 'post'>;
    expectTypeOf<Preview['reviewRequired']>().toEqualTypeOf<boolean>();
    expectTypeOf<Preview['summary']['partial']>().toEqualTypeOf<boolean>();
    expectTypeOf<
      NonNullable<Preview['items'][number]['price']>['lineTotal']
    >().toEqualTypeOf<number>();
    expectTypeOf<Finalized['status']>().toEqualTypeOf<'QUOTED' | 'IN_REVIEW'>();
    expectTypeOf<
      NonNullable<Finalized['review']>['reviewItemNos']
    >().toEqualTypeOf<number[]>();
    expectTypeOf<Command['requestedDueDate']>().toEqualTypeOf<
      string | null | undefined
    >();
  });
});
