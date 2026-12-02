import type { ReactNode } from 'react';
import Link from 'next/link';
import { createQuoteErrorMessage } from '@/features/quotes/utils/create-quote-error-message';
import { isApiError } from '@/lib/api';

export const REQUOTE_LINK = 'font-semibold underline underline-offset-4';

type RequoteErrorCases = {
  /** 404: 주문이 없을 때 할 일. 주문 상세는 '내 주문 목록에서', 목록은 '목록을 새로 불러와' */
  notFound: string;
  /** 410 · 422: 쓸 수 없는 파일. details.itemNo가 있으면 그 품목 번호를 준다 */
  unusableFile: (itemNo: string | undefined) => ReactNode;
};

/**
 * '다시 견적 받기'(POST /orders/{orderNo}/reorder) 실패 문구. 주문 상세(07)와 내 주문 목록(08)이 함께 쓴다 (S15P31D110-326).
 * 화면마다 다른 것은 주문이 없을 때와 쓸 수 없는 파일이 있을 때의 할 일뿐이다
 */
export function requoteErrorMessage(
  error: unknown,
  { notFound, unusableFile }: RequoteErrorCases,
): ReactNode {
  if (!isApiError(error)) return createQuoteErrorMessage(error);
  switch (error.status) {
    // 응답을 못 받아 견적이 만들어졌는지 모른다. 다시 누르면 한 장 더 생길 수 있다
    case 0:
      return (
        <>
          새 견적이 만들어졌는지 확인하지 못했어요. 다시 시도하기 전에{' '}
          <Link href="/quotes" className={REQUOTE_LINK}>
            내 견적
          </Link>
          을 확인해주세요.
        </>
      );
    case 401:
      return '로그인이 만료됐어요. 다시 로그인해주세요.';
    case 403:
      return '이 주문에서 다시 견적을 받을 수 없어요.';
    case 404:
      return `주문을 찾을 수 없어요. ${notFound}`;
    case 410:
    case 422: {
      const itemNo = error.details.itemNo;
      return unusableFile(typeof itemNo === 'string' ? itemNo : undefined);
    }
    default:
      return createQuoteErrorMessage(error);
  }
}
