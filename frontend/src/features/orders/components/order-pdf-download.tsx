'use client';

import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';
import { useOrderPdf } from '../hooks/use-order-pdf';
import { ORDER_PDF_ERROR_MESSAGE } from '../utils/order-pdf';

/**
 * 주문서 PDF 받기 (F3-02, P1). 주 행동이 아니라 테두리 버튼으로, 금액이 있는 카드 맨 아래에 둔다 (docs/ui-rules.md 2.5).
 * 받는 동안은 버튼을 끄고 '받는 중'을 보인다. 실패 안내는 버튼 아래에 빨간 문구로만 둔다. 같은 일을 하는 버튼을
 * 또 두지 않고 위 버튼을 가리킨다 (docs/ui-rules.md 2.3). 모든 주문 상태에서 받을 수 있어 버튼을 숨기지 않는다.
 * 고객 주문 상세(07)와 운영자 주문 상세(11)가 같이 쓴다
 */
export function OrderPdfDownload({
  orderNo,
  className,
}: Readonly<{
  orderNo: string;
  className?: string;
}>) {
  const { downloading, error, download } = useOrderPdf(orderNo);
  return (
    <div className={cn('grid gap-3', className)}>
      <Button
        loading={downloading}
        loadingText="받는 중"
        onClick={() => {
          download();
        }}
      >
        주문서 PDF 받기
      </Button>
      {error && (
        <p role="alert" className="text-label text-danger">
          <Sentences text={ORDER_PDF_ERROR_MESSAGE[error]} />
        </p>
      )}
    </div>
  );
}
