'use client';

import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import type {
  OrderDetail,
  OrderItem,
} from '@/features/orders/api/order-detail-api';
import { useProductionFile } from '../hooks/use-production-file';
import {
  canDownloadProductionFile,
  PRODUCTION_FILE_STATUS_NOTE,
} from '../utils/production-file';

/**
 * 품목의 출력용 파일 받기 (F4-03). 제작에 쓰는 mm 단위 파일이다. 화면 미리보기용 파일이나 고객 원본과 다르다.
 * 제작 대기 · 제작 중 · 제작 완료 주문에서만 받을 수 있어 그 밖의 주문에는 버튼 대신 안내만 둔다.
 * 받는 동안은 버튼을 끄고 '받는 중'을 보인다. 실패 안내는 버튼 아래 빨간 문구로만 둔다(같은 일을 하는 버튼을 또 두지 않는다).
 * 주문 상태가 서버와 달랐다는 실패는 onChanged로 주문을 다시 받는다
 */
export function OpsProductionFileDownload({
  order,
  item,
  onChanged,
}: Readonly<{
  order: Pick<OrderDetail, 'orderNo' | 'status'>;
  item: Pick<OrderItem, 'itemNo'>;
  onChanged: () => void;
}>) {
  const { downloading, failure, download } = useProductionFile(
    order.orderNo,
    item.itemNo,
    onChanged,
  );
  const allowed = canDownloadProductionFile(order);
  return (
    <div className="grid justify-items-start gap-2 pt-1">
      {allowed ? (
        <>
          <Button
            size="sm"
            loading={downloading}
            loadingText="받는 중"
            aria-label={`${item.itemNo} 출력용 파일 받기`}
            onClick={() => {
              download();
            }}
          >
            출력용 파일 받기
          </Button>
          <p className="text-caption text-muted-foreground">
            제작에 쓰는 mm 단위 파일이에요. 화면 미리보기용 파일과 달라요.
          </p>
        </>
      ) : (
        <p className="text-caption text-muted-foreground">
          {PRODUCTION_FILE_STATUS_NOTE}
        </p>
      )}
      {failure && (
        <p role="alert" className="text-label text-danger">
          <Sentences text={failure.message} />
        </p>
      )}
    </div>
  );
}
