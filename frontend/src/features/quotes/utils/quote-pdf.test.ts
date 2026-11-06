import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import { canDownloadQuotePdf, quotePdfError } from './quote-pdf';
import { quoteSheetFixture } from './test-quote-sheet';

describe('canDownloadQuotePdf', () => {
  it.each(['QUOTED', 'ACCEPTED', 'EXPIRED'] as const)(
    '가격이 확정된 %s는 받을 수 있다',
    (status) => {
      expect(canDownloadQuotePdf(quoteSheetFixture({ status }))).toBe(true);
    },
  );

  it.each(['IN_REVIEW', 'REJECTED'] as const)(
    '%s는 받을 수 없다(서버 409)',
    (status) => {
      expect(canDownloadQuotePdf(quoteSheetFixture({ status }))).toBe(false);
    },
  );

  it('금액이 빠진 품목이 있으면(partial) 받을 수 없다', () => {
    const quote = quoteSheetFixture();
    expect(
      canDownloadQuotePdf({
        ...quote,
        summary: { ...quote.summary, partial: true },
      }),
    ).toBe(false);
  });
});

describe('quotePdfError', () => {
  it.each([
    [new ApiError(409, 'QUOTE_PDF_UNAVAILABLE', ''), 'unavailable'],
    [new ApiError(404, 'NOT_FOUND', ''), 'notFound'],
    [new ApiError(401, 'GUEST_SESSION_REQUIRED', ''), 'notFound'],
    [new ApiError(0, NETWORK_ERROR, ''), 'failed'],
    [new ApiError(503, 'SERVICE_UNAVAILABLE', ''), 'failed'],
    [new ApiError(403, 'FORBIDDEN', ''), 'failed'],
    [new Error('boom'), 'failed'],
  ])('%s → %s', (error, kind) => {
    expect(quotePdfError(error)).toBe(kind);
  });
});
