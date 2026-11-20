import { Badge } from '@/components/ui/badge';
import { phoneDisplay } from '@/shared/utils/phone';
import type { SavedAddress } from '../api/addresses-api';
import { addressLine, addressName } from '../utils/address-form';

/**
 * 저장한 배송지 한 건: 이름(없으면 받는 분) · 기본 배송지 표시, 받는 분 · 연락처, 주소, 배송 요청.
 * 주소는 07 '받는 곳'처럼 봉투에 적는 순서로 한 덩어리로 둔다. 내 정보의 배송지 카드와 주문 화면의 배송지 목록이 함께 쓴다.
 * 배송지 목록에서는 버튼 안에 들어가므로 문단(p · div) 대신 줄로 놓은 span으로 그린다
 */
export function AddressSummary({
  address,
}: Readonly<{ address: SavedAddress }>) {
  const label = address.label?.trim();
  return (
    <span className="grid min-w-0 gap-1 text-body wrap-anywhere">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
        {addressName(address)}
        {address.isDefault && (
          <Badge tone="info" icon={null}>
            기본 배송지
          </Badge>
        )}
      </span>
      <span className="text-label text-muted-foreground">
        {label && <>{address.recipientName} · </>}
        <span className="sr-only">연락처 </span>
        <span className="tabular-nums">{phoneDisplay(address.phone)}</span>
      </span>
      <span>
        <span className="tabular-nums">({address.postalCode})</span>{' '}
        {addressLine(address)}
      </span>
      {address.note && (
        <span className="text-label text-muted-foreground">
          배송 요청 <span className="text-foreground">{address.note}</span>
        </span>
      )}
    </span>
  );
}
