import type { paths } from './api-schema';

/**
 * 백엔드 OpenAPI 명세에서 만든 타입(api-schema.ts, 자동 생성)을 경로·메서드로 꺼낸다.
 * 경로는 apiRequest에 넘기는 것처럼 /api/v1을 뺀 명세 경로이고, 경로 변수는 `{quoteNo}` 그대로 쓴다.
 * 메서드는 그 경로에 명세가 있는 것만 쓸 수 있다(없으면 컴파일 오류).
 *
 *   const me = await apiRequest<ApiResponse<'/me', 'get'>>('/me');
 *   const body: ApiRequestBody<'/orders', 'post'> = { … };
 */
type StripPrefix<K> = K extends `/api/v1${infer P}` ? P : never;
export type ApiPath = StripPrefix<keyof paths>;
export type ApiMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

type PathItem<P extends ApiPath> = `/api/v1${P}` extends infer K extends
  keyof paths
  ? paths[K]
  : never;

/** 그 경로에 명세가 있는 메서드 (`ApiMethodOf<'/quotes/{quoteNo}'>` = 'get' | 'patch' | 'delete') */
export type ApiMethodOf<P extends ApiPath> = {
  [M in ApiMethod]: [NonNullable<PathItem<P>[M]>] extends [never] ? never : M;
}[ApiMethod];

type Operation<P extends ApiPath, M extends ApiMethodOf<P>> = NonNullable<
  PathItem<P>[M]
>;
type JsonBody<T> = T extends { content: { 'application/json': infer B } }
  ? B
  : never;

/**
 * 성공 응답인데 JSON 본문이 아니거나(파일 등) 본문이 없는 200·201·202.
 * never로 두면 조용히 지나가므로 표식으로 남긴다. 만나면 명세를 확인하고 apiRequest 대신 직접 처리한다.
 */
export type UnsupportedResponse = {
  readonly __unsupportedResponse: 'JSON 본문이 없는 성공 응답 (명세 확인 필요)';
};

type SuccessStatus = 200 | 201 | 202 | 204;
type SuccessBody<S, Status> = Status extends 204
  ? void
  : S extends { content: { 'application/json': infer B } }
    ? B
    : UnsupportedResponse;

/**
 * 명세의 연산 객체(api-schema.ts의 operations[…])에서 성공 응답 본문을 꺼낸다. ApiResponse가 이걸 쓴다.
 * 연산(O)을 그대로 받는 조건부 타입이라 O가 never(명세에 없는 메서드)면 결과도 never
 */
export type OperationResponse<O> = O extends { responses: infer R }
  ? {
      [Status in keyof R & SuccessStatus]: SuccessBody<R[Status], Status>;
    }[keyof R & SuccessStatus]
  : never;
type RequestBodyOf<O> = O extends { requestBody?: infer B }
  ? JsonBody<NonNullable<B>>
  : never;
type QueryOf<O> = O extends { parameters: { query?: infer Q } }
  ? NonNullable<Q>
  : never;

/**
 * 성공 응답 본문. 명세의 2xx(200·201·202·204)를 모두 합친다.
 * JSON 본문은 그 타입, 204는 void, 그 밖은 UnsupportedResponse
 */
export type ApiResponse<
  P extends ApiPath,
  M extends ApiMethodOf<P>,
> = OperationResponse<Operation<P, M>>;

/** 요청 본문 (JSON). 본문이 없는 API는 never */
export type ApiRequestBody<
  P extends ApiPath,
  M extends ApiMethodOf<P>,
> = RequestBodyOf<Operation<P, M>>;

/** 쿼리 매개변수 (apiRequest의 query 옵션). 명세에 없으면 never */
export type ApiQuery<P extends ApiPath, M extends ApiMethodOf<P>> = QueryOf<
  Operation<P, M>
>;
