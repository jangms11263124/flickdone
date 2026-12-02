import { existsSync } from 'node:fs';
import { HttpStatus } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { ApiError } from '../common/api-error';
import { phoneText } from '../common/phone';
import type { Tx } from '../common/idempotency.service';
import type { Db } from '../db/drizzle.module';
import { finishes, materials } from '../db/schema';
import type { MemberOrderDetail } from '../orders/order-query.schema';
import type { FinalizedQuote } from '../quotes/quote.schema';
import type { PdfCell, PdfColumn, PdfModel } from './pdf-renderer';

/** 재질·후공정 코드 → 이름. 비활성 마스터도 이름은 보여 준다 */
export type MasterNames = Map<string, string>;

export async function loadMasterNames(
  db: Db | Tx,
  materialCodes: string[],
  finishCodes: string[],
): Promise<MasterNames> {
  const [m, f] = await Promise.all([
    materialCodes.length
      ? db
          .select({ code: materials.code, name: materials.name })
          .from(materials)
          .where(inArray(materials.code, materialCodes))
      : [],
    finishCodes.length
      ? db
          .select({ code: finishes.code, name: finishes.name })
          .from(finishes)
          .where(inArray(finishes.code, finishCodes))
      : [],
  ]);
  return new Map([
    ...m.map((r) => [`M:${r.code}`, r.name] as const),
    ...f.map((r) => [`F:${r.code}`, r.name] as const),
  ]);
}

// 견적 상태는 화면과 달리 공식 문서용 표기를 쓴다
const QUOTE_STATUS: Record<string, string> = {
  QUOTED: '견적 발행',
  ACCEPTED: '주문 확정',
  EXPIRED: '주문 기한 지남',
};
const ORDER_STATUS: Record<MemberOrderDetail['status'], string> = {
  RECEIVED: '접수',
  REVIEWING: '확인 중',
  QUEUED: '제작 대기',
  PRINTING: '제작 중',
  COMPLETED: '제작 완료',
  SHIPPED: '출고',
  CANCELLED: '취소',
  REJECTED: '반려',
};
const PAYMENT_STATUS: Record<MemberOrderDetail['paymentStatus'], string> = {
  UNPAID: '결제 대기',
  PAID: '결제 완료',
  REFUND_REQUESTED: '환불 대기',
  REFUNDED: '환불 완료',
};

const COLUMNS: PdfColumn[] = [
  { title: '번호', width: 26, align: 'center' },
  { title: '품목 · 조건' },
  { title: '수량', width: 40, align: 'right' },
  { title: '단가(원)', width: 64, align: 'right' },
  { title: '수량 할인', width: 44, align: 'right' },
  { title: '후공정비(원)', width: 62, align: 'right' },
  { title: '품목 합계(원)', width: 72, align: 'right' },
];
// 합계 칸은 공급가 · 부가세 · 합계만 둔다. 반올림 전 품목 합계는 공급가와 거의 같아 헷갈려 뺐다 (4차 QA 11번 · S15P31D110-393)
const AMOUNT_NOTE =
  '품목 금액은 부가세 별도 공급가액이며, 합계는 공급가액에 부가세를 포함한 청구 금액입니다.';

const won = (krw: number) => krw.toLocaleString('ko-KR');
/** quantityDiscountRate는 가격에 곱하는 계수(0.95 = 5% 할인, 1 = 할인 없음). 화면과 같게 소수 한 자리 */
const discount = (rate: number) => {
  const percent = Math.round((1 - rate) * 1000) / 10;
  return percent > 0 ? `${percent}%` : '-';
};
const kst = (iso: string | Date, time = false) =>
  new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    dateStyle: 'long',
    ...(time ? { timeStyle: 'short' as const } : {}),
  }).format(new Date(iso));

type Line = {
  no: string;
  fileName: string | null;
  materialCode: string;
  finishCodes: string[];
  layerHeightMm: number;
  quantity: number;
  unitPrice: number;
  quantityDiscountRate: number;
  lineFixedCost: number;
  lineTotal: number;
};
/** 후공정은 세 개씩 한 줄. 많아도 줄 단위로 다음 쪽에 이어 그릴 수 있다 (MR !197 리뷰) */
function finishLines(names: string[]): string[] {
  if (!names.length) return ['후공정: 없음'];
  const lines: string[] = [];
  for (let i = 0; i < names.length; i += 3)
    lines.push(names.slice(i, i + 3).join(', '));
  return lines.map(
    (text, i) =>
      `${i === 0 ? '후공정: ' : ''}${text}${i < lines.length - 1 ? ',' : ''}`,
  );
}
function row(line: Line, names: MasterNames): PdfCell[] {
  const material = names.get(`M:${line.materialCode}`) ?? line.materialCode;
  return [
    line.no,
    [
      line.fileName ?? '(이름 없는 파일)',
      `${material} · 레이어 ${line.layerHeightMm}mm`,
      ...finishLines(
        line.finishCodes.map((code) => names.get(`F:${code}`) ?? code),
      ),
    ],
    won(line.quantity),
    won(line.unitPrice),
    discount(line.quantityDiscountRate),
    won(line.lineFixedCost),
    won(line.lineTotal),
  ];
}

/** 공급자 표기 (.env SUPPLIER_*). 기업 확인 전에는 더미값이고, 빈 항목은 쓰지 않는다 */
export type Supplier = {
  name?: string | undefined;
  businessNumber?: string | undefined;
  address?: string | undefined;
  sealImage?: string | undefined;
};
/** 표 위 공급자·받는 분과 주문서 구매자·받는 곳. 정보가 없으면 `-` */
export type Parties = {
  supplier: Supplier;
  recipient: string | null;
  buyer?: string | null;
  /** 주문서 받는 곳(배송지). 견적서에는 없다 */
  destination?: string | null;
};

/**
 * 주문서 받는 곳 서식: `(우편번호) 주소 상세 주소`. 07 주문 상세 받는 곳 카드와 같은 순서다 (5차 QA).
 * 배송 정보가 없는 예전 주문·탈퇴로 지운 주문은 null(-)
 */
export function destinationText(
  shipping:
    | { postalCode: string; address1: string; address2: string | null }
    | null
    | undefined,
): string | null {
  if (!shipping) return null;
  const postal = shipping.postalCode.trim();
  const address = [shipping.address1, shipping.address2]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return [postal && `(${postal})`, address].filter(Boolean).join(' ') || null;
}

/**
 * 문서에 표시할 사람의 이름 · 연락처 서식.
 * 연락처가 없는 예전 회원·주문은 이름만 표시한다.
 */
export function recipientText(
  contact:
    { recipientName: string | null; phone: string | null } | null | undefined,
  memberName: string | null,
): string | null {
  if (!contact) return memberName;
  return (
    [contact.recipientName, contact.phone && phoneText(contact.phone)]
      .filter(Boolean)
      .join(' · ') || null
  );
}

/** 타입을 붙인 ConfigService<Env, true>(알림 발송기)와 붙이지 않은 것을 함께 받는다 */
export type ConfigReader = { get(key: string): unknown };

export function supplierFromEnv(config?: ConfigReader): Supplier {
  const read = (key: string) => {
    const value = config?.get(key);
    return typeof value === 'string' ? value : undefined;
  };
  const seal = read('SUPPLIER_SEAL_IMAGE');
  return {
    name: read('SUPPLIER_NAME'),
    businessNumber: read('SUPPLIER_BUSINESS_NUMBER'),
    address: read('SUPPLIER_ADDRESS'),
    sealImage: seal && existsSync(seal) ? seal : undefined, // 파일이 없으면 직인만 빼고 만든다
  };
}

/** 표 위 사람 줄. 공급자 줄은 견적서에만 둔다(주문서는 5차 QA로 뺐다) */
function partyMeta(
  { supplier, recipient }: Parties,
  buyer?: string | null,
  { withSupplier = true }: { withSupplier?: boolean } = {},
): [string, string][] {
  const line = withSupplier
    ? [
        supplier.name,
        supplier.businessNumber && `사업자번호 ${supplier.businessNumber}`,
        supplier.address,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  return [
    ...(line ? [['공급자', line] as [string, string]] : []),
    ...(buyer === undefined
      ? []
      : [['구매자', buyer ?? '-'] as [string, string]]),
    ['받는 분', recipient ?? '-'],
  ];
}

/** 견적서는 가격이 확정된 리비전만 (api.md 5장 목록의 totalWithVat와 같은 기준) */
export function isIssuedQuote(
  detail: FinalizedQuote | { status: string },
): detail is FinalizedQuote {
  return (
    'revisionNo' in detail &&
    detail.status in QUOTE_STATUS &&
    detail.items.every((item) => item.price !== null)
  );
}

export function issuedQuote(
  detail: FinalizedQuote | { status: string },
): FinalizedQuote {
  if (!isIssuedQuote(detail))
    throw new ApiError(
      HttpStatus.CONFLICT,
      'QUOTE_PDF_UNAVAILABLE',
      '가격이 확정된 견적만 견적서를 받을 수 있습니다',
      { status: detail.status },
    );
  return detail;
}

export function quoteCodes(quote: FinalizedQuote) {
  return {
    materials: quote.items.flatMap((i) => i.options.materialCode ?? []),
    finishes: quote.items.flatMap((i) => i.options.finishCodes),
  };
}

export function quoteDocument(
  quote: FinalizedQuote,
  names: MasterNames,
  now: Date,
  parties: Parties,
): PdfModel {
  const { summary } = quote;
  return {
    title: '견적서',
    number: `${quote.quoteNo} (r${quote.revisionNo})`,
    seal: parties.supplier.sealImage,
    meta: [
      ...partyMeta(parties),
      ['상태', QUOTE_STATUS[quote.status] ?? quote.status],
      ['출력일', kst(now)],
      ['주문 기한', quote.expiresAt ? kst(quote.expiresAt, true) : '-'],
      ['희망 납기', quote.requestedDueDate ?? '없음'],
      [
        '예상 납기',
        summary.expectedDueDate
          ? `${summary.expectedDueDate} (영업일 ${summary.leadTimeBusinessDays}일)`
          : '-',
      ],
    ],
    columns: COLUMNS,
    rows: quote.items.map((item) => {
      // issuedQuote가 가격·옵션이 다 있는 품목만 남긴다
      const { price, options } = item;
      return row(
        {
          no: String(item.itemNo),
          fileName: item.file.name,
          materialCode: options.materialCode ?? '-',
          finishCodes: options.finishCodes,
          layerHeightMm: options.layerHeightMm ?? 0,
          quantity: options.quantity ?? 0,
          unitPrice: price!.unitPrice,
          quantityDiscountRate: price!.quantityDiscountRate,
          lineFixedCost: price!.lineFixedCost,
          lineTotal: price!.lineTotal,
        },
        names,
      );
    }),
    totals: [
      ['공급가', won(summary.total)],
      ['부가세', won(summary.vat)],
      ['합계', `${won(summary.totalWithVat)}원`],
    ],
    notes: [
      AMOUNT_NOTE,
      ...(summary.minimumOrderMet
        ? []
        : [
            `최소 주문 금액(부가세 포함)까지 ${won(summary.shortfallKrw)}원이 부족하여 주문이 제한됩니다.`,
          ]),
      ...(quote.status === 'EXPIRED'
        ? [
            '본 견적서는 주문 기한이 지났습니다. 주문하시려면 견적을 다시 받으시기 바랍니다.',
          ]
        : []),
    ],
  };
}

/** 주문서 희망 납기 칸. 고른 날짜가 없으면 기본 납기(예상 납기)에 '(기본 납기)'를 붙이고, 그것도 없으면 '없음' */
export function dueText(
  requested: string | null,
  expected: string | null,
): string {
  if (requested) return requested;
  return expected ? `${expected} (기본 납기)` : '없음';
}

export function orderCodes(order: MemberOrderDetail) {
  return {
    materials: order.items.map((i) => i.materialCode),
    finishes: order.items.flatMap((i) => i.finishCodes),
  };
}

export function orderDocument(
  order: MemberOrderDetail,
  names: MasterNames,
  now: Date,
  parties: Parties,
): PdfModel {
  const settled = ['CANCELLED', 'REJECTED'].includes(order.status);
  const remake = order.remakeCharge.totalKrw + order.remakeCharge.vatKrw;
  return {
    title: '주문서',
    number: order.orderNo,
    seal: parties.supplier.sealImage,
    meta: [
      // 주문서에는 공급자 줄을 두지 않는다 (5차 QA)
      ...partyMeta(parties, parties.buyer ?? null, { withSupplier: false }),
      // 받는 분 바로 아래에 배송지를 둔다 (5차 QA)
      ['받는 곳', parties.destination ?? '-'],
      ['상태', ORDER_STATUS[order.status]],
      [
        '결제',
        // 결제 전에 취소·반려된 주문은 받을 돈이 없다 (화면 표기와 같음)
        settled && order.paymentStatus === 'UNPAID'
          ? '결제 없음'
          : PAYMENT_STATUS[order.paymentStatus],
      ],
      ['주문일', kst(order.createdAt)],
      ['출력일', kst(now)],
      ['견적번호', `${order.quote.quoteNo} (r${order.quote.revisionNo})`],
      // 비워 두고 주문했으면 예상 납기(주문일 + 제작 기간, 재제작이면 새 예상 납기)를 기본 납기로 보인다 (5차 QA, 저장하지 않음)
      ['희망 납기', dueText(order.requestedDueDate, order.expectedDueDate)],
      // 재제작 추가 청구는 아래 합계(청구 금액)와 따로 받는다
      ...(remake > 0
        ? [
            [
              '재제작 추가 청구',
              `${won(remake)}원 (부가세 포함, ${order.remakeCharge.pending ? '입금 대기' : '입금 완료'})`,
            ] satisfies [string, string],
          ]
        : []),
      [
        '제작 기간',
        order.leadTimeBusinessDays === null
          ? '-'
          : `영업일 ${order.leadTimeBusinessDays}일`,
      ],
    ],
    columns: COLUMNS,
    rows: order.items.map((item) =>
      row(
        {
          ...item,
          // ORD-261020-0003-01 → 01 (주문번호는 위에 있다)
          no: item.itemNo.slice(item.itemNo.lastIndexOf('-') + 1),
        },
        names,
      ),
    ),
    totals: [
      ['공급가', won(order.total)],
      ['부가세', won(order.vat)],
      ['합계', `${won(order.chargeAmount)}원`],
    ],
    notes: [AMOUNT_NOTE],
  };
}
