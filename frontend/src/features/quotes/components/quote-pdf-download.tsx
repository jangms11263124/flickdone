'use client';

import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';
import type { QuoteSheet } from '../api/quote-sheet-api';
import { useQuotePdf } from '../hooks/use-quote-pdf';
import {
  QUOTE_PDF_ERROR_MESSAGE,
  type QuotePdfError,
} from '../utils/quote-pdf';
import { RetryAlert } from './retry-alert';

/**
 * 견적서 PDF 받기 (F2-07, P1). 주 버튼(주문하기)과 다투지 않게 테두리 버튼으로 둔다 (docs/ui-rules.md 2.1 · 2.2).
 * 받는 동안은 버튼을 끄고 '받는 중'을 보인다. 실패 안내는 버튼 아래에 둔다
 */
export function QuotePdfDownload({
  quote,
  onReload,
  className,
}: {
  quote: Pick<QuoteSheet, 'quoteNo' | 'revisionNo'>;
  /** 상태가 바뀌었거나 견적을 찾을 수 없을 때 견적서를 다시 불러온다 */
  onReload: () => void;
  className?: string;
}) {
  const { downloading, error, download } = useQuotePdf(quote);
  return (
    <div className={cn('grid gap-3', className)}>
      <Button
        loading={downloading}
        loadingText="받는 중"
        onClick={() => void download()}
      >
        견적서 PDF 받기
      </Button>
      {error && <QuotePdfAlert error={error} onReload={onReload} />}
    </div>
  );
}

/**
 * 받지 못했을 때 안내. 다시 누르면 되는 실패는 위 버튼을 가리키는 빨간 문구만 두고(같은 일을 하는 버튼을 또 두지 않음),
 * 상태가 바뀌었거나 찾을 수 없으면 '견적서 다시 불러오기'를 옆에 둔다 (docs/ui-rules.md 2.3)
 */
function QuotePdfAlert({
  error,
  onReload,
}: {
  error: QuotePdfError;
  onReload: () => void;
}) {
  const message = QUOTE_PDF_ERROR_MESSAGE[error];
  if (error === 'failed') {
    return (
      <p role="alert" className="text-label text-danger">
        <Sentences text={message} />
      </p>
    );
  }
  return (
    <RetryAlert
      message={message}
      actionLabel="견적서 다시 불러오기"
      onRetry={onReload}
    />
  );
}
