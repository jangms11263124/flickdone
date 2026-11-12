import { apiDownload, apiRequest, type DownloadedFile } from '@/lib/api';
import type { ApiResponse } from '@/shared/types/api';
import { customerCatalogName } from '../utils/catalog-label';

// S15P31D110-168(제작 조건)의 fetchQuote · isDraftQuote · catalog-api가 develop에 들어오면 그쪽으로 합친다

/** 견적 상세: DRAFT면 접수 옵션만, 확정 뒤에는 revisionNo가 있는 견적서 (docs/quote-api-guide.md) */
type QuoteResponse = ApiResponse<'/quotes/{quoteNo}', 'get'>;
/** 확정된 견적서 (QUOTED · IN_REVIEW · ACCEPTED · REJECTED · EXPIRED) */
export type QuoteSheet = Extract<QuoteResponse, { revisionNo: number }>;
export type QuoteSheetItem = QuoteSheet['items'][number];
export type ItemPrice = NonNullable<QuoteSheetItem['price']>;
export type ItemDfm = QuoteSheetItem['dfm'];
export type DfmCheck = ItemDfm['checks'][number];
export type QuoteRevision = ApiResponse<
  '/quotes/{quoteNo}/revisions/{revisionNo}',
  'get'
>;

export function fetchQuoteRevision(
  quoteNo: string,
  revisionNo: number,
  signal?: AbortSignal,
): Promise<QuoteRevision> {
  return apiRequest<QuoteRevision>(
    `/quotes/${encodeURIComponent(quoteNo)}/revisions/${revisionNo}`,
    { signal },
  );
}

/** 재질 · 후공정 code → 이름. required 후공정(기본 후처리 · 서포트 제거)은 모든 품목에 들어간다 */
export type CatalogNames = {
  materials: Map<string, string>;
  finishes: Map<string, { name: string; required: boolean }>;
};

/** 견적서 조회 (GET /quotes/{quoteNo}). DRAFT면 null — 제작 조건 화면으로 보낸다 */
export async function fetchQuoteSheet(
  quoteNo: string,
  signal?: AbortSignal,
): Promise<QuoteSheet | null> {
  const quote = await apiRequest<QuoteResponse>(
    `/quotes/${encodeURIComponent(quoteNo)}`,
    { signal },
  );
  return 'revisionNo' in quote ? quote : null;
}

/**
 * 견적서 PDF (GET /quotes/{quoteNo}/pdf, P1). 가격이 확정된 QUOTED · ACCEPTED · EXPIRED만 받을 수 있다(그 밖은 409 QUOTE_PDF_UNAVAILABLE).
 * 파일 이름은 응답 헤더를 따르고, 헤더가 없으면 같은 규칙(quote-{quoteNo}-r{revisionNo}.pdf, docs/api.md 5장)으로 짓는다
 */
export async function fetchQuotePdf(
  quote: Pick<QuoteSheet, 'quoteNo' | 'revisionNo'>,
  signal?: AbortSignal,
): Promise<DownloadedFile & { fileName: string }> {
  const { blob, fileName } = await apiDownload(
    `/quotes/${encodeURIComponent(quote.quoteNo)}/pdf`,
    { signal },
  );
  return {
    blob,
    fileName: fileName ?? `quote-${quote.quoteNo}-r${quote.revisionNo}.pdf`,
  };
}

/** 재질 · 후공정 이름 (GET /materials · /finishes, 공개). 활성 목록이라 없는 code는 화면에서 code 그대로 쓴다 */
export async function fetchCatalogNames(
  signal?: AbortSignal,
  /** 고객 화면은 영어 괄호를 뺀 이름(customerCatalogName), 운영 화면은 재질 관리에 적은 이름 그대로 */
  audience: 'customer' | 'ops' = 'customer',
): Promise<CatalogNames> {
  const shown = (name: string) =>
    audience === 'customer' ? customerCatalogName(name) : name;
  const [materials, finishes] = await Promise.all([
    apiRequest<ApiResponse<'/materials', 'get'>>('/materials', {
      signal,
      auth: false,
    }),
    apiRequest<ApiResponse<'/finishes', 'get'>>('/finishes', {
      signal,
      auth: false,
    }),
  ]);
  return {
    materials: new Map(materials.items.map((m) => [m.code, shown(m.name)])),
    finishes: new Map(
      finishes.items.map((f) => [
        f.code,
        { name: shown(f.name), required: f.required },
      ]),
    ),
  };
}
