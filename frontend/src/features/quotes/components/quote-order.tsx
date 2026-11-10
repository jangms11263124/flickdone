'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Money } from '@/components/ui/amount';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { PrivacyConsent } from '@/features/auth/components/privacy-consent';
import { useSessionStore } from '@/features/auth/stores/session-store';
import type { FieldErrors } from '@/features/auth/utils/auth-validation';
import { focusField } from '@/features/auth/utils/focus-field';
import { DepositAccountBox } from '@/features/orders/components/deposit-account';
import { formatKstDateTime, formatQuantity } from '@/lib/format';
import { useKeepReadingPosition } from '@/shared/hooks/use-keep-reading-position';
import type { CatalogNames, QuoteSheet } from '../api/quote-sheet-api';
import { usePlaceOrder } from '../hooks/use-place-order';
import { useQuoteEvents } from '../hooks/use-quote-events';
import { useQuoteSheet, useTimePassed } from '../hooks/use-quote-sheet';
import {
  confirmBlockedNote,
  orderWarnings,
  type WarnedItem,
} from '../utils/order-confirm';
import {
  SHIPPING_FIELDS,
  SHIPPING_PRIVACY_ITEMS,
  initialShipping,
  shippingBody,
  validateShipping,
  type ServerFieldErrors,
  type ShippingField,
  type ShippingValues,
} from '../utils/order-shipping';
import { decodeQuoteNo, quoteSheetPath } from '../utils/quote-route';
import {
  EXPIRED_NOTICE,
  explanationsUpdated,
  isExpired,
  itemConditions,
  itemTitle,
  lineBreakdown,
  orderBlockedReason,
  revisionLabel,
} from '../utils/quote-sheet';
import { OrderShippingFields } from './order-shipping-fields';
import { QuoteLoadError } from './quote-load-error';
import { QuoteSteps } from './quote-steps';
import { AMOUNT_ROW, DueDates } from './quote-summary';

// 제목을 테두리 위가 아니라 카드 안에 둔다 (띄운 legend는 일반 칸처럼 놓인다)
const LEGEND = 'float-left text-title font-semibold';
// 체크박스 줄 전체를 누르는 영역으로 쓰고 높이를 44px로 둔다(글자 한 줄 20px + 위아래 12px)
const CHECK_LABEL =
  'flex min-h-11 cursor-pointer items-start gap-2.5 py-3 text-label';

/**
 * 05-3 주문 정보 · 확정 (F3-02). 주문할 수 있는 견적(QUOTED · 만료 전 · 금액 확정 · 최소 금액 충족)만 들어오고,
 * 아니면 견적서(05 · 06)로 보낸다. 견적서가 주문할 수 없는 이유를 보여 준다.
 * 받는 분 · 연락처 · 배송지와 배송 정보 · 진행 알림 동의를 함께 보낸다 (S15P31D110-290, docs/screens.md 5장 92 ~ 94번)
 */
export function QuoteOrder() {
  const { quoteNo } = useParams<{ quoteNo: string }>();
  const decoded = decodeQuoteNo(quoteNo);
  // 다른 견적으로 옮기면 체크와 멱등성 키를 처음부터
  return <QuoteOrderLoader key={decoded} quoteNo={decoded} />;
}

function QuoteOrderLoader({ quoteNo }: { quoteNo: string }) {
  const router = useRouter();
  const { state, reload, refresh } = useQuoteSheet(quoteNo);
  const sheetPath = quoteSheetPath(quoteNo);
  const leaving =
    state.status === 'draft' ||
    (state.status === 'ready' && orderBlockedReason(state.quote) !== null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const rememberReading = useKeepReadingPosition(state);
  // 견적을 받은 직후 들어오면 DFM 설명이 몇 초 뒤 AI 문구로 바뀐다. 변경 신호로 그 설명만 받아 경고 확인 글을 바꾼다 (F2-04).
  // 상태 · 차수가 바뀐 신호(만료 · 다른 곳에서 주문 등)는 받지 않는다. 받으면 견적서로 옮겨져 적던 배송 정보가 사라진다.
  // 그런 바뀜은 지금처럼 유효기간 시계와 주문 확정 응답(409)이 알린다
  const live =
    state.status === 'ready' && state.quote.status === 'QUOTED' && !leaving;
  useQuoteEvents(quoteNo, live, () => {
    if (state.status !== 'ready') return;
    const current = state.quote;
    return refresh({
      accept: (next) => explanationsUpdated(current, next),
      // 경고 확인 카드가 길어져도 적던 칸이 밀리지 않게 한다 (docs/ui-rules.md 5.11)
      beforeApply: () => rememberReading(bodyRef.current),
    });
  });

  useEffect(() => {
    if (leaving) router.replace(sheetPath);
  }, [leaving, router, sheetPath]);

  // 견적서로 옮기는 중에는 04 단계를 켜지 않는다 (05 견적서도 이미 주문한 견적 · DRAFT는 단계 표시를 뺀다)
  return (
    <>
      {!leaving && <QuoteSteps current="order" />}
      {state.status === 'error' ? (
        <QuoteLoadError {...state} onRetry={reload} />
      ) : state.status === 'ready' && !leaving ? (
        <div ref={bodyRef} className="contents">
          <OrderForm quote={state.quote} names={state.names} />
        </div>
      ) : (
        <p role="status" className="py-12 text-body text-muted-foreground">
          {leaving ? '견적서로 옮기는 중이에요' : '견적을 불러오는 중이에요'}
        </p>
      )}
    </>
  );
}

function OrderForm({
  quote,
  names,
}: {
  quote: QuoteSheet;
  names: CatalogNames | null;
}) {
  const noteId = useId();
  // 화면을 연 채 유효기간이 지나면 주문 확정 대신 새 견적을 안내한다
  const expired = isExpired(quote, useTimePassed(quote.expiresAt));
  const { warned, clean } = orderWarnings(quote.items);
  const warningCount = warned.reduce(
    (sum, item) => sum + item.warnings.length,
    0,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [agreed, setAgreed] = useState(false);
  // 회원 정보의 이름 · 연락처를 처음 한 번 채워 둔다(로그인한 고객만 들어온다)
  const [shipping, setShipping] = useState<ShippingValues>(() =>
    initialShipping(useSessionStore.getState().user),
  );
  const [shippingErrors, setShippingErrors] = useState<
    FieldErrors<ShippingField>
  >({});
  const [shippingAgreed, setShippingAgreed] = useState(false);
  const [notifications, setNotifications] = useState(true);
  const consentId = useId();
  // 서버 칸 오류 뒤 포커스를 옮길 칸 이름
  const focusAfterPlacing = useRef<string | null>(null);
  const showServerErrors = (errors: ServerFieldErrors) => {
    const { shippingPrivacy, ...fields } = errors;
    setShippingErrors(fields);
    // 동의 거절은 체크를 풀어 아래 막힌 이유로 다시 알린다(체크된 채 '동의해주세요'만 보이지 않게)
    if (shippingPrivacy) setShippingAgreed(false);
    // 주문하는 중에는 칸이 잠겨(fieldset disabled) 포커스를 받지 못해 잠금이 풀린 뒤 옮긴다(아래 효과)
    focusAfterPlacing.current =
      SHIPPING_FIELDS.find((field) => fields[field]) ??
      (shippingPrivacy ? consentId : null);
  };
  const { place, placing, failure } = usePlaceOrder(quote);
  // 주문하는 중이 풀릴 때 한 번 옮긴다. 다음 제출에서 비운다
  useEffect(() => {
    if (!placing && focusAfterPlacing.current) {
      focusField(formRef.current, focusAfterPlacing.current);
    }
  }, [placing]);

  const note = confirmBlockedNote({
    remaining: warningCount - checked.size,
    agreed,
    shippingAgreed,
  });
  // 다시 눌러도 같은 결과인 실패(만료 · 이미 주문 · 리비전 바뀜 등) 뒤에는 잠근다
  const canConfirm = !expired && note === null && failure?.canRetry !== false;

  const toggle = (key: string, on: boolean) =>
    setChecked((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const changeShipping = (patch: Partial<ShippingValues>) => {
    setShipping((current) => ({ ...current, ...patch }));
    // 고친 칸의 오류만 지운다 (우편번호 · 주소는 주소 찾기 칸 하나에 보인다)
    setShippingErrors((current) => {
      const next = { ...current };
      for (const field of Object.keys(patch) as ShippingField[]) {
        delete next[field === 'address1' ? 'postalCode' : field];
      }
      return next;
    });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canConfirm || placing) return;
    focusAfterPlacing.current = null;
    const errors = validateShipping(shipping);
    // 오류 문구가 칸에 이어진 뒤 포커스해야 칸 이름과 함께 읽힌다
    flushSync(() => setShippingErrors(errors));
    const first = SHIPPING_FIELDS.find((field) => errors[field]);
    if (first) {
      focusField(formRef.current, first);
      return;
    }
    place(
      {
        ...(warningCount > 0 && { acknowledgeDfmWarnings: true }),
        shipping: shippingBody(shipping),
        consents: {
          shippingPrivacy: shippingAgreed,
          statusNotifications: notifications,
        },
      },
      showServerErrors,
    );
  };

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={submit}
      className="grid gap-6 pt-6 md:pt-8"
    >
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-6">
          <header className="grid gap-1">
            <h1 className="text-page">주문 정보 확인</h1>
            <p className="text-body text-muted-foreground">
              견적서{' '}
              <span className="font-mono whitespace-nowrap tabular-nums">
                {quote.quoteNo}
              </span>{' '}
              · {revisionLabel(quote.revisionNo)}
              {quote.expiresAt && (
                <>
                  {' · '}
                  <span className="tabular-nums">
                    {formatKstDateTime(quote.expiresAt)}
                  </span>
                  까지 유효
                </>
              )}
              {' · '}주문하면 지금 조건과 금액 그대로 제작해요.
            </p>
          </header>
          {expired && (
            <p className="rounded-card bg-warning-bg p-4 text-body text-warning">
              <Sentences text={EXPIRED_NOTICE} />
            </p>
          )}
          <OrderItems quote={quote} names={names} />
          {warned.length > 0 && (
            <WarningChecks
              warned={warned}
              clean={clean}
              total={warningCount}
              checked={checked}
              onToggle={toggle}
              disabled={placing || expired}
            />
          )}
          <OrderShippingFields
            values={shipping}
            errors={shippingErrors}
            disabled={placing || expired}
            onChange={(field, value) => changeShipping({ [field]: value })}
            onPickAddress={changeShipping}
          />
        </div>

        <div className="grid content-start gap-4">
          <OrderSummary quote={quote} />
          <PaymentSteps amount={quote.summary.totalWithVat} expired={expired} />
          <fieldset
            disabled={placing || expired}
            className="grid rounded-card border border-border bg-card px-4 pt-4 pb-1"
          >
            <legend className={`${LEGEND} mb-1`}>동의</legend>
            <label className={CHECK_LABEL}>
              <input
                type="checkbox"
                checked={agreed}
                onChange={(event) => setAgreed(event.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              {warningCount > 0
                ? '[필수] 품목 · 수량 · 금액과 제작 경고를 확인했어요'
                : '[필수] 품목 · 수량 · 금액을 확인했어요'}
            </label>
            <PrivacyConsent items={SHIPPING_PRIVACY_ITEMS}>
              <label className={CHECK_LABEL}>
                <input
                  id={consentId}
                  name={consentId}
                  type="checkbox"
                  checked={shippingAgreed}
                  onChange={(event) => setShippingAgreed(event.target.checked)}
                  className="mt-0.5 size-4 shrink-0 accent-primary"
                />
                [필수] 배송 정보 수집 · 이용 동의
              </label>
            </PrivacyConsent>
            <label className={CHECK_LABEL}>
              <input
                type="checkbox"
                checked={notifications}
                onChange={(event) => setNotifications(event.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              [선택] 출력 시작 · 제작 완료 · 출고 알림 메일 받기
            </label>
          </fieldset>
        </div>
      </div>

      <footer className="sticky bottom-0 z-10 -mx-4 grid gap-3 border-t border-border bg-background px-4 py-3 md:-mx-8 md:px-8 lg:flex lg:flex-wrap lg:items-center lg:gap-4">
        {failure && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-danger lg:basis-full"
          >
            <p className="min-w-0">
              <Sentences text={failure.message} />
            </p>
            {failure.link && (
              <Link
                href={failure.link.href}
                className="font-semibold underline underline-offset-4"
              >
                {failure.link.label}
              </Link>
            )}
          </div>
        )}
        {/* 실패 안내가 떠 있어도 아직 막힌 이유는 따로 보인다 */}
        <p
          id={noteId}
          role="status"
          className="text-label text-warning lg:flex-1"
        >
          {!expired && note}
        </p>
        <div className="flex flex-wrap gap-2 max-md:[&>*]:flex-1 lg:ml-auto">
          <Link
            href={quoteSheetPath(quote.quoteNo)}
            className={buttonVariants()}
          >
            견적서로 돌아가기
          </Link>
          {expired ? (
            <Link
              href="/quote/new"
              className={buttonVariants({ variant: 'primary' })}
            >
              새 견적 받기
            </Link>
          ) : (
            <Button
              type="submit"
              variant="primary"
              disabled={!canConfirm}
              loading={placing}
              loadingText="주문하는 중"
              aria-describedby={note ? noteId : undefined}
            >
              주문 확정
            </Button>
          )}
        </div>
      </footer>
    </form>
  );
}

/** 제작 조건 · 품목 금액 요약. 조건 바꾸기(05-2)가 생기면 '견적서에서 바꾸기'를 붙인다 */
function OrderItems({
  quote,
  names,
}: {
  quote: QuoteSheet;
  names: CatalogNames | null;
}) {
  return (
    <section
      aria-labelledby="order-items-title"
      className="grid gap-3 rounded-card border border-border bg-card p-4"
    >
      <h2 id="order-items-title" className="text-title font-semibold">
        제작 조건 · 품목{' '}
        <span className="font-normal text-muted-foreground">
          {quote.items.length}개
        </span>
      </h2>
      <ul className="grid gap-2">
        {quote.items.map((item) => {
          const { quantity } = item.options;
          const line = item.price && lineBreakdown(item.price, quantity);
          // 05 단가 내역처럼 할인율로 금액이 맞을 때만 할인을 적는다 (운영자가 정한 금액이면 빼기)
          const discounted =
            line && line.discount !== null && line.discountPercent > 0;
          const parts = [
            ...itemConditions(item.options, names),
            ...(quantity === null ? [] : [formatQuantity(quantity)]),
            ...(discounted ? [`${line.discountPercent}% 할인`] : []),
          ];
          return (
            <li
              key={item.itemNo}
              className="flex items-baseline justify-between gap-3"
            >
              <p className="min-w-0 text-body [overflow-wrap:anywhere]">
                <span className="font-mono font-semibold">
                  {itemTitle(item)}
                </span>{' '}
                <span className="text-muted-foreground">
                  {parts.join(' · ')}
                </span>
              </p>
              {item.price && (
                <Money amount={item.price.lineTotal} className="text-body" />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 경고(WARN) 항목별 체크. 모두 체크해야 주문을 확정할 수 있다 (docs/screens.md 1장 05-3) */
function WarningChecks({
  warned,
  clean,
  total,
  checked,
  onToggle,
  disabled,
}: {
  warned: WarnedItem[];
  clean: string[];
  total: number;
  checked: ReadonlySet<string>;
  onToggle: (key: string, on: boolean) => void;
  disabled: boolean;
}) {
  return (
    <fieldset
      disabled={disabled}
      className="grid gap-3 rounded-card border border-warning bg-card p-4"
    >
      <legend className={`${LEGEND} flex items-center gap-2`}>
        제작 경고 확인{' '}
        <span className="font-normal text-warning tabular-nums">
          {checked.size} / {total}
        </span>
      </legend>
      <p className="text-caption text-muted-foreground">
        <Sentences text="확인한 경고 때문에 출력이 실패하면 다시 만드는 비용을 추가로 청구하고 납기도 늦어져요. 그 밖의 이유로 실패하면 추가 비용 없이 다시 만들어요." />
      </p>
      {warned.map((item) => (
        <div key={item.itemNo} className="grid gap-2">
          <p className="text-label font-semibold [overflow-wrap:anywhere]">
            {item.title}
          </p>
          <ul className="grid">
            {item.warnings.map((warning) => (
              <li key={warning.key}>
                <label className={CHECK_LABEL}>
                  <input
                    type="checkbox"
                    checked={checked.has(warning.key)}
                    onChange={(event) =>
                      onToggle(warning.key, event.target.checked)
                    }
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                  />
                  <span className="grid gap-0.5">
                    <span>
                      {warning.rule}
                      {warning.measure && (
                        <span className="text-muted-foreground tabular-nums">
                          {' '}
                          ({warning.measure})
                        </span>
                      )}
                    </span>
                    {warning.explanation && (
                      <span className="text-caption text-muted-foreground">
                        <Sentences text={warning.explanation} />
                      </span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {clean.length > 0 && (
        <p className="text-caption text-muted-foreground [overflow-wrap:anywhere]">
          {clean.join(' · ')}은 경고가 없어요.
        </p>
      )}
    </fieldset>
  );
}

/** 공급가(부가세 별도) · 부가세 · 합계와 납기. 주문하면 이 금액이 청구 금액이 된다 */
function OrderSummary({ quote }: { quote: QuoteSheet }) {
  const { summary } = quote;
  return (
    <section
      aria-labelledby="order-summary-title"
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id="order-summary-title" className="text-title font-semibold">
        주문 요약
      </h2>
      <dl className="grid gap-2 text-body">
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">공급가 (부가세 별도)</dt>
          <dd>
            <Money amount={summary.total} />
          </dd>
        </div>
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">부가세 (10%)</dt>
          <dd>
            <Money amount={summary.vat} />
          </dd>
        </div>
        <div className={`${AMOUNT_ROW} mt-1 border-t border-border pt-3`}>
          <dt className="text-title">합계</dt>
          <dd>
            <Money amount={summary.totalWithVat} className="text-price" />
          </dd>
        </div>
      </dl>
      <DueDates quote={quote} />
    </section>
  );
}

const ORDER_FLOW = ['접수', '결제 · 파일 확인', '제작 대기', '제작 중'];

/**
 * 결제 · 진행 순서와 입금 계좌. 주문하면 합계가 청구 금액이 된다.
 * 계좌는 기업 계좌를 받기 전까지 0으로 채운 임시 값이다 (docs/screens.md 4장 '고객 결제 방법' · 5장 99번).
 * 유효기간이 지나 주문할 수 없으면 주문 없이 입금하지 않게 계좌를 숨긴다
 */
function PaymentSteps({
  amount,
  expired,
}: {
  amount: number;
  expired: boolean;
}) {
  return (
    <section
      aria-labelledby="payment-steps-title"
      className="grid gap-3 rounded-card bg-secondary p-4"
    >
      <div className="grid gap-2">
        <h2 id="payment-steps-title" className="text-label font-semibold">
          결제 · 진행 순서
        </h2>
        <p className="text-caption text-muted-foreground">
          <Sentences
            text={
              expired
                ? '주문을 확정하면 청구 금액을 메일로 보내드려요.'
                : '주문을 확정하면 청구 금액을 메일로 보내드려요. 아래 계좌로 입금해주세요.'
            }
          />
        </p>
      </div>
      {!expired && <DepositAccountBox amount={amount} />}
      <div className="grid gap-2">
        <p className="text-caption text-muted-foreground">
          입금이 확인되면 파일을 마지막으로 점검하고 제작을 시작해요.
        </p>
        <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-muted-foreground">
          {ORDER_FLOW.map((step, index) => (
            <li key={step} className="flex items-center gap-1.5">
              {index > 0 && <span aria-hidden="true">→</span>}
              {step}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
