import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';
import { itemName } from './finalize-error-message';
import { EXPIRED_NOTICE } from './quote-sheet';

/**
 * 주문 확정 실패 안내. link는 고객이 이어서 갈 곳 (견적서는 옆에 돌아가기 버튼이 있어 넣지 않는다).
 * canRetry가 false면 다시 눌러도 같은 결과라 주문 확정을 잠근다
 */
export type OrderFailure = {
  message: string;
  canRetry: boolean;
  link?: { href: string; label: string };
};

const NEW_QUOTE = { href: '/quote/new', label: '새 견적 받기' };
const TRY_AGAIN: OrderFailure = {
  message: '주문하지 못했어요. 잠시 후 다시 시도해주세요.',
  canRetry: true,
};

/**
 * 주문 확정(POST /orders) 실패를 고객 문구로 바꾼다 (docs/api.md 7장 POST /orders 에러, 11장)
 */
export function orderErrorMessage(
  error: unknown,
  nameOf: (itemNo: number) => string | undefined,
): OrderFailure {
  if (!isApiError(error)) return TRY_AGAIN;
  switch (error.code) {
    case 'MINIMUM_ORDER_NOT_MET': {
      const { shortfallKrw } = error.details;
      const short =
        typeof shortfallKrw === 'number'
          ? `최소 주문 금액까지 ${formatMoney(shortfallKrw)}이 모자라요.`
          : '최소 주문 금액이 안 돼요.';
      // 견적서(옆 '견적서로 돌아가기')의 조건 바꾸기로 수량을 늘리면 된다 (2차 QA 추가 1)
      return {
        message: `${short} 견적서로 돌아가 조건 바꾸기로 수량을 늘려주세요.`,
        canRetry: false,
      };
    }
    case 'QUOTE_REVISION_CHANGED':
      return {
        message:
          '견적 내용이 바뀌었어요. 견적서로 돌아가 바뀐 내용을 확인한 뒤 다시 주문해주세요.',
        canRetry: false,
      };
    case 'QUOTE_EXPIRED':
      return { message: EXPIRED_NOTICE, canRetry: false, link: NEW_QUOTE };
    case 'DFM_WARN_NOT_ACKNOWLEDGED':
      return {
        message:
          '확인하지 않은 경고가 있어요. 견적서로 돌아가 경고를 다시 확인해주세요.',
        canRetry: false,
      };
    case 'QUOTE_NOT_PURCHASABLE':
      return {
        message: '이미 주문했거나 지금은 주문할 수 없는 견적이에요.',
        canRetry: false,
        link: { href: '/orders', label: '내 주문 보기' },
      };
    case 'FILE_INVALID':
    case 'FILE_DELETED':
      return {
        message: `${itemName(error.details, nameOf)}을 읽을 수 없어 주문할 수 없어요. 새 견적을 받아주세요.`,
        canRetry: false,
        link: NEW_QUOTE,
      };
    // INCH 파일인데 출력용 mm 파일이 없음. 파일을 다시 분석해야 풀린다 (docs/api.md 11장)
    case 'UNIT_CONVERSION_REQUIRED':
      return {
        message: `${itemName(error.details, nameOf)}의 출력용 파일이 없어 지금은 주문할 수 없어요. 파일을 다시 분석해야 해요.`,
        canRetry: false,
      };
    case 'IDEMPOTENCY_KEY_IN_PROGRESS':
      return {
        message: '주문을 처리하고 있어요. 잠시 후 다시 눌러주세요.',
        canRetry: true,
      };
    case 'NOT_FOUND':
      return {
        message: '견적을 찾을 수 없어요. 주소를 확인해주세요.',
        canRetry: false,
        link: { href: '/quotes', label: '내 견적 보기' },
      };
    case 'RATE_LIMITED':
      return { message: RATE_LIMITED_MESSAGE, canRetry: true };
    case NETWORK_ERROR:
      return {
        message: '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
        canRetry: true,
      };
    default:
      return TRY_AGAIN;
  }
}
