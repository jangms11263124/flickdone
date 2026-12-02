import type { Mail } from '../mail/mailer';

/** 메일에 넣을 값. 보낼 때 DB에서 지금 값을 읽어 채운다 (notification-sender.ts) */
export type MailFacts = {
  orderNo?: string;
  quoteNo?: string;
  amountKrw?: number; // 부가세 포함
  reason?: string | null; // 반려 사유, 견적 조정 사유
  refund?: boolean; // 결제한 주문의 취소·반려
  remake?: { chargeKrw: number; vatKrw: number; dueDate: string }; // dueDate = YYYY-MM-DD
  expiresAt?: Date | null;
};

/** 메일에 꼭 필요한 값이 없음 → 빈 값으로 보내지 않고 RENDER_FAILED로 재시도 (ERD 7.4) */
export class MissingFactError extends Error {}

function need<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined)
    throw new MissingFactError(`${what}이(가) 없습니다.`);
  return value;
}

type Body = { subject: string; lines: string[]; path: string };

const won = (krw: number) => `${krw.toLocaleString('ko-KR')}원`;
const kst = (d: Date) =>
  new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(d);

function order(f: MailFacts, title: string, lines: string[]): Body {
  const orderNo = need(f.orderNo, '주문번호');
  return {
    subject: `[flickdone] ${title} (${orderNo})`,
    lines: [`주문번호: ${orderNo}`, ...lines],
    path: `/orders/${orderNo}`,
  };
}

function quote(f: MailFacts, title: string, lines: string[]): Body {
  const quoteNo = need(f.quoteNo, '견적번호');
  return {
    subject: `[flickdone] ${title} (${quoteNo})`,
    lines: [`견적번호: ${quoteNo}`, ...lines],
    path: `/quotes/${quoteNo}`,
  };
}

const amount = (f: MailFacts) => won(need(f.amountKrw, '금액'));
const reasonLine = (f: MailFacts) => (f.reason ? [`사유: ${f.reason}`] : []);
const refundLine = (f: MailFacts) =>
  f.refund ? ['결제하신 금액은 환불해드립니다.'] : [];

/** 알림 종류(template)별 문구 (docs/erd.md 6.9·7.4). 모르는 종류면 undefined */
const TEMPLATES = {
  ORDER_RECEIVED: (f) =>
    order(f, '주문이 접수되었습니다', [
      `청구 금액: ${amount(f)} (부가세 포함)`,
      '입금이 확인되면 다시 알려드립니다.',
    ]),
  PAYMENT_CONFIRMED: (f) =>
    order(f, '결제가 확인되었습니다', [
      `결제 금액: ${amount(f)}`,
      '확인을 거쳐 제작을 준비합니다.',
    ]),
  REMAKE_PAYMENT_CONFIRMED: (f) =>
    order(f, '추가 청구 입금이 확인되었습니다', [
      `입금 금액: ${amount(f)}`,
      '재제작을 진행합니다.',
    ]),
  REFUND_COMPLETED: (f) =>
    order(f, '환불이 완료되었습니다', [
      `환불 금액: ${amount(f)}`,
      '결제하신 금액을 돌려 드렸습니다.',
    ]),
  ORDER_PRINTING: (f) => order(f, '제작을 시작했습니다', []),
  ORDER_COMPLETED: (f) => order(f, '제작이 끝났습니다', ['곧 출고합니다.']),
  ORDER_SHIPPED: (f) => order(f, '주문이 출고되었습니다', []),
  ORDER_CANCELLED: (f) => order(f, '주문이 취소되었습니다', refundLine(f)),
  ORDER_REJECTED: (f) =>
    order(f, '주문이 반려되었습니다', [...reasonLine(f), ...refundLine(f)]),
  ORDER_REMAKE_CHARGE: (f) => {
    const r = need(f.remake, '추가 청구 정보');
    // 운영자가 청구액을 0원으로 정할 수 있다 → 입금 안내 없이 새 납기만 (입금 없이 다시 제작됨)
    if (r.chargeKrw === 0)
      return order(f, '재제작 안내', [
        '고객 사유로 다시 제작합니다. 추가 청구는 없습니다.',
        `새 예상 납기: ${r.dueDate}`,
      ]);
    return order(f, '재제작 추가 청구 안내', [
      '고객 사유로 다시 제작합니다.',
      `추가 청구: ${won(r.chargeKrw)} + 부가세 ${won(r.vatKrw)} = ${won(r.chargeKrw + r.vatKrw)}`,
      `새 예상 납기: ${r.dueDate}`,
      '입금이 확인되면 제작을 다시 시작합니다.',
    ]);
  },
  QUOTE_APPROVED: (f) =>
    quote(f, '견적 검토가 끝났습니다', [
      `청구 금액: ${amount(f)} (부가세 포함)`,
      ...(f.expiresAt ? [`주문 기한: ${kst(f.expiresAt)}까지`] : []),
    ]),
  QUOTE_ADJUSTED: (f) =>
    quote(f, '운영자가 견적을 조정했습니다', [
      ...reasonLine(f),
      `청구 금액: ${amount(f)} (부가세 포함)`,
      ...(f.expiresAt ? [`주문 기한: ${kst(f.expiresAt)}까지`] : []),
    ]),
  // 반려는 금액이 없는 견적(가격 미정)에도 나가야 하므로 금액을 넣지 않는다
  QUOTE_REJECTED: (f) => quote(f, '견적이 반려되었습니다', reasonLine(f)),
} satisfies Record<string, (f: MailFacts) => Body>;

export type TemplateName = keyof typeof TEMPLATES;

// hasOwn: 'toString' 같은 Object 기본 이름을 종류로 착각하지 않게
export const hasTemplate = (template: string): template is TemplateName =>
  Object.hasOwn(TEMPLATES, template);

export function notificationMail(
  template: TemplateName,
  to: string,
  facts: MailFacts,
  appOrigin: string,
): Mail {
  const build: (f: MailFacts) => Body = TEMPLATES[template];
  const { subject, lines, path } = build(facts);
  return {
    to,
    subject,
    text: [...lines, '', new URL(path, appOrigin).href].join('\n'),
  };
}
