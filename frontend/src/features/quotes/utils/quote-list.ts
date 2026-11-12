import { formatKstDate } from '@/lib/format';
import type { QuoteListPage } from '../api/quote-list-api';
import { quoteEditPath, quoteOrderPath, quoteSheetPath } from './quote-route';

/** 견적 목록(GET /quotes)의 한 줄. 08 견적 탭 · 02 다시 온 고객의 최근 견적에서 쓴다 */
export type QuoteListItem = QuoteListPage['items'][number];
type QuoteStatus = QuoteListItem['status'];

/**
 * 화면에 보일 상태. 서버는 기한이 지난 QUOTED를 EXPIRED로 주는데, 그 판단과 이 기기의 시각이 어긋나면 맞춘다.
 * now는 목록을 받은 시각(렌더링 밖에서 정한 값)이라 목록을 연 채 기한이 지나는 것은 따라가지 않는다.
 * 그때 주문하기를 누르면 05-3이 견적서(05)로 돌려보내 만료를 보여 준다
 */
export function shownQuoteStatus(
  { status, expiresAt }: Pick<QuoteListItem, 'status' | 'expiresAt'>,
  now: number,
): QuoteStatus {
  if (status !== 'QUOTED' || expiresAt === null) return status;
  const at = Date.parse(expiresAt);
  return !Number.isNaN(at) && at <= now ? 'EXPIRED' : status;
}

/** 이어 할 견적(작성 중 · 검토 중 · 견적 도착). 02 최근 견적 이어 하기는 이것만 보인다 */
export function isResumableQuote(status: QuoteStatus) {
  return status === 'DRAFT' || status === 'IN_REVIEW' || status === 'QUOTED';
}

/**
 * 고객이 버릴 수 있는 견적 (DELETE /quotes/{quoteNo}, docs/api.md). 작성 중 · 주문 가능 · 만료 · 견적 불가.
 * 검토 중 · 주문한 견적은 운영 · 주문이 물려 있어 서버가 409로 막는다. 화면 상태(shownQuoteStatus)를 넘긴다
 */
export function isDiscardableQuote(status: QuoteStatus) {
  return (
    status === 'DRAFT' ||
    status === 'QUOTED' ||
    status === 'EXPIRED' ||
    status === 'REJECTED'
  );
}

/** 목록에서 견적으로 가는 주소. 아직 받지 않은 DRAFT는 02 제작 조건으로 이어 하고, 나머지는 05 · 06 견적서 */
export function quoteListPath(quoteNo: string, status: QuoteStatus) {
  return status === 'DRAFT' ? quoteEditPath(quoteNo) : quoteSheetPath(quoteNo);
}

export type QuoteListAction = {
  label: string;
  href: string;
  /** 주 버튼(파랑). 주문하기만 */
  primary: boolean;
};

/**
 * 고객이 할 일이 있는 견적의 버튼 (docs/screens.md 5장 26번). 견적 도착은 주문하기(05-3 주문 확정),
 * 만들던 견적은 이어 하기(02). 나머지(검토 중 · 주문 완료 · 견적 불가 · 만료)는 버튼 없이 견적번호로 연다
 */
export function quoteListAction(
  quoteNo: string,
  status: QuoteStatus,
): QuoteListAction | null {
  if (status === 'QUOTED') {
    return { label: '주문하기', href: quoteOrderPath(quoteNo), primary: true };
  }
  if (status === 'DRAFT') {
    return { label: '이어 하기', href: quoteEditPath(quoteNo), primary: false };
  }
  return null;
}

/** 차수 '2번째' (견적서의 '2번째 견적'과 같은 말, docs/screens.md 5장 9번). 아직 받지 않은 견적(DRAFT)은 차수가 없어 null */
export function revisionShortLabel(revisionNo: number | null) {
  return revisionNo === null ? null : `${revisionNo}번째`;
}

/** 금액이 없을 때 합계 칸에 쓸 말. 검토 중이면 운영자가 확정한 뒤에 정해진다 (와이어프레임 08) */
export function missingTotalLabel(status: QuoteStatus) {
  return status === 'IN_REVIEW' ? '검토 후 확정' : null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
/** 남은 날이 이만큼 이하면 곧 끝나는 견적으로 노랑 (docs/screens.md 5장 27번) */
export const EXPIRING_SOON_DAYS = 3;

// 한국 날짜 기준 하루 번호. 두 시각이 한국 날짜로 며칠 떨어졌는지 셀 때 쓴다
function kstDay(ms: number) {
  return Math.floor((ms + KST_OFFSET_MS) / DAY_MS);
}

export type Validity = {
  /** 칸에 보일 말: '4일 남음' · '오늘까지' · 만료일 */
  text: string;
  /** 남은 날(한국 날짜 기준, 오늘이면 0). 끝났으면 null */
  daysLeft: number | null;
  /** 유효기간 날짜(한국) 'YYYY-MM-DD' */
  date: string;
  /** 곧 끝남(3일 이하): 노랑 */
  soon: boolean;
  /** 이미 끝남: 흐린 글자 */
  ended: boolean;
};

/**
 * 유효기간 (와이어프레임 08 `10-26 (4일 남음)`을 짧게). status는 shownQuoteStatus 값.
 * 견적 도착은 남은 날(한국 날짜 기준), 만료는 만료일. 그 밖(작성 중 · 검토 중 · 주문됨 · 반려)이나 읽을 수 없으면 null
 */
export function quoteValidity(
  status: QuoteStatus,
  expiresAt: string | null,
  now: number,
): Validity | null {
  if (expiresAt === null || (status !== 'QUOTED' && status !== 'EXPIRED')) {
    return null;
  }
  const at = Date.parse(expiresAt);
  if (Number.isNaN(at)) return null;
  const date = formatKstDate(expiresAt);
  if (status === 'EXPIRED') {
    return { text: date, daysLeft: null, date, soon: false, ended: true };
  }
  const days = Math.max(0, kstDay(at) - kstDay(now));
  return {
    text: days === 0 ? '오늘까지' : `${days}일 남음`,
    daysLeft: days,
    date,
    soon: days <= EXPIRING_SOON_DAYS,
    ended: false,
  };
}

/**
 * 02 최근 견적 카드의 둘째 줄 (와이어프레임 02 다시 온 고객). status는 shownQuoteStatus 값.
 * 견적 도착은 상태 · 금액 · 주문하기와 겹치는 말 대신 유효기간(recentExpiryText)만 보인다 (docs/screens.md 5장 28번).
 * 02에는 이어 할 견적(isResumableQuote)만 오니 나머지 상태는 null
 */
export function recentQuoteNote(
  status: QuoteStatus,
  { itemsCount }: Pick<QuoteListItem, 'itemsCount'>,
) {
  switch (status) {
    case 'DRAFT':
      return `제작 조건 입력 중 · 품목 ${itemsCount}개`;
    case 'IN_REVIEW':
      return '운영자가 확인하고 있어요';
    default:
      return null;
  }
}

/** 02 최근 견적의 유효기간 '3일 후 만료' · '오늘 만료'. 머리글 없는 카드라 무엇이 남았는지 함께 쓴다. 끝났으면 null */
export function recentExpiryText({ daysLeft }: Pick<Validity, 'daysLeft'>) {
  if (daysLeft === null) return null;
  return daysLeft === 0 ? '오늘 만료' : `${daysLeft}일 후 만료`;
}
