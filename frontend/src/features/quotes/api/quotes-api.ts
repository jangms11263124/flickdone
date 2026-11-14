import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

/** 견적 하나에 넣을 수 있는 품목 수 (docs/api.md POST /quotes "품목 0~99개") */
export const MAX_QUOTE_ITEMS = 99;

export type CreateQuoteRequest = ApiRequestBody<'/quotes', 'post'>;
/** 작성 중(DRAFT) 견적: 접수 옵션만 있고 가격 · DFM은 없다 */
export type DraftQuote = ApiResponse<'/quotes', 'post'>;
export type DraftQuoteItem = DraftQuote['items'][number];
/**
 * 마지막 AI 해석 회차의 회차 · 되물음 · 진행 여부. 새로고침 때 이것으로 되살린다. 품목별 제안은 없다
 * (docs/api.md 5장 interpret "새로고침 때 되살리기"). 해석한 적이 없으면 DraftQuote의 값이 null
 */
export type QuoteInterpretation = NonNullable<DraftQuote['interpretation']>;
export type ItemOptionsPatch = ApiRequestBody<
  '/quotes/{quoteNo}/items/{itemNo}',
  'patch'
>;
export type QuotePatch = ApiRequestBody<'/quotes/{quoteNo}', 'patch'>;
export type QuoteItemFileReplace = ApiRequestBody<
  '/quotes/{quoteNo}/items/{itemNo}/file',
  'put'
>;
/** 견적 상세: DRAFT면 DraftQuote, 확정 뒤에는 revisionNo가 있는 견적서 (docs/quote-api-guide.md) */
export type QuoteDetail = ApiResponse<'/quotes/{quoteNo}', 'get'>;
export type FinalizedQuote = ApiResponse<'/quotes/{quoteNo}/finalize', 'post'>;
/** 저장하지 않는 가격 미리보기. 검토 대상이면 reviewRequired · reviewItemNos · reviewNotice (docs/api.md 5장 estimate) */
export type QuoteEstimate = ApiResponse<'/quotes/{quoteNo}/estimate', 'post'>;
export type QuoteEstimateItem = QuoteEstimate['items'][number];
/** 미리보기에 바꿔 볼 옵션. 보낸 품목은 그 옵션으로, 안 보낸 품목은 저장된 옵션으로 계산한다. 보낸 품목의 적층 두께를 빼거나 null이면 기본 두께 (docs/api.md 5장 estimate) */
export type EstimateRequest = ApiRequestBody<
  '/quotes/{quoteNo}/estimate',
  'post'
>;
/**
 * 조건 바꾸기 저장: 원하는 품목 전체 목록(빠진 품목은 견적서에서 빠진다)과 화면에 보이던 차수.
 * 결과가 운영자 확인이면 acceptReview: true가 있어야 저장한다 (docs/api.md 5장 POST revisions)
 */
export type ReviseRequest = ApiRequestBody<
  '/quotes/{quoteNo}/revisions',
  'post'
>;
/** 다음 차수 견적서 (QUOTED 또는 IN_REVIEW). 견적 받기와 같은 형식 */
export type RevisedQuote = ApiResponse<'/quotes/{quoteNo}/revisions', 'post'>;
/** AI 해석 결과: 제안만 있고 서버에 저장되지 않는다 (docs/api.md 5장 interpret) */
export type InterpretResult = ApiResponse<
  '/quotes/{quoteNo}/interpret',
  'post'
>;

const quotePath = (quoteNo: string) => `/quotes/${encodeURIComponent(quoteNo)}`;

/** 품목 번호·조건을 유지하고 파일을 교체해 새 분석 결과로 다시 계산한다 */
export function replaceQuoteItemFile(
  quoteNo: string,
  itemNo: number,
  body: QuoteItemFileReplace,
) {
  return apiRequest<DraftQuote>(`${quotePath(quoteNo)}/items/${itemNo}/file`, {
    method: 'PUT',
    body,
  });
}

/** DRAFT 견적인지 (확정된 견적서에는 revisionNo가 있다) */
export function isDraftQuote(quote: QuoteDetail): quote is DraftQuote {
  return !('revisionNo' in quote);
}

/** 견적 작성 시작 → DRAFT (POST /quotes). 품목은 올린 파일 순서대로 */
export function createQuote(
  body: CreateQuoteRequest,
  signal?: AbortSignal,
): Promise<DraftQuote> {
  return apiRequest<DraftQuote>('/quotes', { method: 'POST', body, signal });
}

/** 견적 상세 (GET /quotes/{quoteNo}) */
export function fetchQuote(
  quoteNo: string,
  signal?: AbortSignal,
): Promise<QuoteDetail> {
  return apiRequest<QuoteDetail>(quotePath(quoteNo), { signal });
}

/**
 * 작성 중 견적 버리기. 되돌릴 수 없고 붙인 사양서도 지워진다. 성공은 204(본문 없음)
 * (DELETE /quotes/{quoteNo}, 없거나 이미 버린 견적은 404, DRAFT가 아니면 409 QUOTE_NOT_EDITABLE)
 */
export function discardQuote(quoteNo: string): Promise<void> {
  return apiRequest<void>(quotePath(quoteNo), { method: 'DELETE' });
}

/** 품목 추가 → 새 품목 번호 (POST /quotes/{quoteNo}/items) */
export function addQuoteItem(quoteNo: string, fileId: string) {
  return apiRequest<ApiResponse<'/quotes/{quoteNo}/items', 'post'>>(
    `${quotePath(quoteNo)}/items`,
    { method: 'POST', body: { fileId } },
  );
}

/** 품목 옵션 수정. 보낸 칸만 바뀌고 견적 전체를 돌려준다 (PATCH /quotes/{quoteNo}/items/{itemNo}) */
export function patchQuoteItem(
  quoteNo: string,
  itemNo: number,
  body: ItemOptionsPatch,
): Promise<DraftQuote> {
  return apiRequest<DraftQuote>(`${quotePath(quoteNo)}/items/${itemNo}`, {
    method: 'PATCH',
    body,
  });
}

/**
 * 품목 빼기. DRAFT에서만 되고 빼고 난 견적 전체를 돌려준다. 번호는 다시 쓰지 않는다
 * (DELETE /quotes/{quoteNo}/items/{itemNo}, 없거나 이미 뺀 품목은 404, DRAFT가 아니면 409 QUOTE_NOT_EDITABLE).
 * 마지막 품목을 빼면 서버가 견적도 지운다. keepQuote면 빈 DRAFT로 남긴다(확정 전 말로 만든 모델이 있을 때)
 */
export function removeQuoteItem(
  quoteNo: string,
  itemNo: number,
  { keepQuote = false }: { keepQuote?: boolean } = {},
): Promise<DraftQuote> {
  const query = keepQuote ? '?keepQuote=true' : '';
  return apiRequest<DraftQuote>(
    `${quotePath(quoteNo)}/items/${itemNo}${query}`,
    { method: 'DELETE' },
  );
}

/** 사양서 · 메모 · 희망 납기 수정 (PATCH /quotes/{quoteNo}). 사양서를 바꾸거나 빼면(null) 이전 것은 서버가 지운다 */
export function patchQuote(
  quoteNo: string,
  body: QuotePatch,
): Promise<DraftQuote> {
  return apiRequest<DraftQuote>(quotePath(quoteNo), { method: 'PATCH', body });
}

/** 견적서 전체 가격 미리보기. 저장하지 않고, 빈 본문이면 저장된 옵션 전체로 계산한다 (POST /quotes/{quoteNo}/estimate) */
export function estimateQuote(
  quoteNo: string,
  body: EstimateRequest,
  signal?: AbortSignal,
): Promise<QuoteEstimate> {
  return apiRequest<QuoteEstimate>(`${quotePath(quoteNo)}/estimate`, {
    method: 'POST',
    body,
    signal,
  });
}

/**
 * 요청 글 · 되물음 답변을 AI가 해석해 품목별 제안을 돌려준다. 부를 때마다 회차가 올라간다
 * (POST /quotes/{quoteNo}/interpret). 제안 반영은 고객이 품목 옵션 수정으로 한다
 */
export function interpretQuote(
  quoteNo: string,
  text: string,
): Promise<InterpretResult> {
  return apiRequest<InterpretResult>(`${quotePath(quoteNo)}/interpret`, {
    method: 'POST',
    body: { text },
  });
}

/**
 * 저장된 옵션으로 견적 받기 → QUOTED 또는 IN_REVIEW (POST /quotes/{quoteNo}/finalize).
 * 결과가 운영자 확인이면 acceptReview: true가 있어야 저장한다. 없으면 409 REVIEW_CONFIRMATION_REQUIRED이고
 * 아무것도 저장하지 않는다. 화면은 확인받은 뒤 새 키로 다시 보낸다(use-draft-quote)
 */
export function finalizeQuote(
  quoteNo: string,
  idempotencyKey: string,
  acceptReview = false,
): Promise<FinalizedQuote> {
  return apiRequest<FinalizedQuote>(`${quotePath(quoteNo)}/finalize`, {
    method: 'POST',
    body: acceptReview ? { acceptReview: true } : {},
    idempotencyKey,
  });
}

/**
 * 조건을 바꿔 다음 차수 견적 받기 → QUOTED 또는 IN_REVIEW (POST /quotes/{quoteNo}/revisions).
 * 같은 키 · 같은 본문은 처음 응답을 돌려준다. 확인이 필요하다는 409는 키에 남지 않아 acceptReview를 붙여 같은 키로 다시 보내도 된다
 */
export function reviseQuote(
  quoteNo: string,
  body: ReviseRequest,
  idempotencyKey: string,
): Promise<RevisedQuote> {
  return apiRequest<RevisedQuote>(`${quotePath(quoteNo)}/revisions`, {
    method: 'POST',
    body,
    idempotencyKey,
  });
}
