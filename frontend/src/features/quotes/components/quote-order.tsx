'use client';

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Checkbox } from '@/components/ui/checkbox';
import { RenameFileButton } from '@/features/files/components/rename-file';
import { Money } from '@/components/ui/amount';
import { BreakableName } from '@/components/ui/breakable-name';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { AddressPickerDialog } from '@/features/addresses/components/address-picker-dialog';
import { useAddressBook } from '@/features/addresses/hooks/use-address-book';
import {
  addressShipping,
  createAddressBody,
  matchingAddress,
} from '@/features/addresses/utils/address-form';
import { PrivacyConsent } from '@/features/auth/components/privacy-consent';
import { useSessionStore } from '@/features/auth/stores/session-store';
import type { FieldErrors } from '@/features/auth/utils/auth-validation';
import { focusField } from '@/features/auth/utils/focus-field';
import { formatQuantity } from '@/lib/format';
import { formatKstDeadline } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import { useInView } from '@/shared/hooks/use-in-view';
import { useKeepReadingPosition } from '@/shared/hooks/use-keep-reading-position';
import type { CatalogNames, QuoteSheet } from '../api/quote-sheet-api';
import { usePlaceOrder } from '../hooks/use-place-order';
import { useQuoteEvents } from '../hooks/use-quote-events';
import { useQuoteSheet, useTimePassed } from '../hooks/use-quote-sheet';
import {
  confirmBlockedNote,
  orderWarnings,
  type OrderWarning,
  type WarnedItem,
} from '../utils/order-confirm';
import {
  SHIPPING_FIELDS,
  SHIPPING_PRIVACY_ITEMS,
  initialShipping,
  ownerShipping,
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
} from '../utils/quote-sheet';
import { OrderShippingFields } from './order-shipping-fields';
import { QuoteLoadError } from './quote-load-error';
import { QuoteSteps } from './quote-steps';
import { AmountBreakdown, TotalAmountRow } from './amount-rows';
import { DueDates } from './quote-summary';
import { ABOVE_BOTTOM_BAR, barTotalClass } from './total-line';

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

function QuoteOrderLoader({ quoteNo }: Readonly<{ quoteNo: string }>) {
  const router = useRouter();
  const { state, reload, refresh } = useQuoteSheet(quoteNo);
  // 파일 이름을 바꾸면 화면을 비우지 않고 견적서를 다시 읽는다 (4차 QA 8번)
  const renamed = () => {
    refresh();
  };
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

  let body: ReactNode;
  if (state.status === 'error') {
    body = <QuoteLoadError {...state} onRetry={reload} />;
  } else if (state.status === 'ready' && !leaving) {
    body = (
      <div ref={bodyRef} className="contents">
        <OrderForm
          quote={state.quote}
          names={state.names}
          onRenamed={renamed}
        />
      </div>
    );
  } else {
    body = (
      <output className="block py-12 text-body text-muted-foreground">
        {leaving ? '견적서로 옮기는 중이에요' : '견적을 불러오는 중이에요'}
      </output>
    );
  }

  // 견적서로 옮기는 중에는 04 단계를 켜지 않는다 (05 견적서도 이미 주문한 견적 · DRAFT는 단계 표시를 뺀다)
  return (
    <>
      {!leaving && <QuoteSteps current="order" />}
      {body}
    </>
  );
}

function OrderForm({
  quote,
  names,
  onRenamed,
}: Readonly<{
  quote: QuoteSheet;
  names: CatalogNames | null;
  onRenamed: () => void;
}>) {
  const noteId = useId();
  // 화면을 연 채 유효기간이 지나면 주문 확정 대신 새 견적을 안내한다
  const expired = isExpired(quote, useTimePassed(quote.expiresAt));
  const { warned } = orderWarnings(quote.items);
  const warningCount = warned.reduce(
    (sum, item) => sum + item.warnings.length,
    0,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const [cardTotalRef, cardTotalSeen] =
    useInView<HTMLDivElement>(ABOVE_BOTTOM_BAR);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [agreed, setAgreed] = useState(false);
  // 회원 정보의 이름 · 연락처를 처음 한 번 채워 둔다(로그인한 고객만 들어온다)
  const [shipping, setShipping] = useState<ShippingValues>(() =>
    initialShipping(useSessionStore.getState().user),
  );
  const owner = ownerShipping(useSessionStore((state) => state.user));
  // 저장한 배송지 (내 정보의 배송지 카드). 받는 분 · 배송 칸에 손대기 전이면 기본 배송지를 채워 둔다.
  // 불러오지 못해도 주문은 그대로 할 수 있어 따로 알리지 않는다(목록 · 저장 체크박스만 없다)
  const shippingTouched = useRef(false);
  const { state: addressState } = useAddressBook((book) => {
    const preferred = book.items.find((address) => address.isDefault);
    if (preferred && !shippingTouched.current)
      setShipping(addressShipping(preferred));
  });
  const addressBook =
    addressState.status === 'ready' ? addressState.data : null;
  const savedAddresses = addressBook?.items ?? [];
  const [pickingAddress, setPickingAddress] = useState(false);
  // 지금 칸의 값과 같은 저장한 배송지. 있으면 다시 저장할 것이 없다
  const matchedAddress = matchingAddress(shipping, savedAddresses);
  const addressFull =
    addressBook !== null && savedAddresses.length >= addressBook.limit;
  // 새로 적은 배송지를 목록에 저장할지. 한 번만 쓰는 주소가 쌓이지 않게 꺼 둔 채 시작한다
  const [saveAddress, setSaveAddress] = useState(false);
  const [shippingErrors, setShippingErrors] = useState<
    FieldErrors<ShippingField>
  >({});
  const [shippingAgreed, setShippingAgreed] = useState(false);
  // 주소 찾기를 못 쓸 때(불러오지 못함 · 찾는 주소 없음) 우편번호 · 주소를 직접 입력한다
  const [manualAddress, setManualAddress] = useState(false);
  // [선택] 진행 알림은 고객이 고르게 처음에 비워 둔다(와이어프레임은 처음부터 체크, docs/screens.md 5장)
  const [notifications, setNotifications] = useState(false);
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
  // 만료되면 '새 견적 받기'가 할 일이라 막힌 이유를 비운다
  const blocked = !expired && note !== null;

  const toggle = (key: string, on: boolean) =>
    setChecked((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const changeShipping = (patch: Partial<ShippingValues>) => {
    shippingTouched.current = true;
    setShipping((current) => ({ ...current, ...patch }));
    // 고친 칸의 오류만 지운다. 주소 찾기로 고르면 우편번호 · 주소가 함께 바뀌어 두 칸 오류가 함께 지워진다
    setShippingErrors((current) => {
      const next = { ...current };
      for (const field of Object.keys(patch) as ShippingField[]) {
        delete next[field];
      }
      return next;
    });
  };
  const startManualAddress = () => {
    setManualAddress(true);
    // '주소 찾기로 주소를 골라주세요.'는 직접 입력하면 맞지 않아 지운다. 다음 제출에서 칸마다 다시 알린다
    setShippingErrors((current) => {
      const next = { ...current };
      delete next.postalCode;
      delete next.address1;
      return next;
    });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canConfirm || placing) return;
    focusAfterPlacing.current = null;
    const errors = validateShipping(shipping, manualAddress);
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
      manualAddress,
      // 주문한 뒤 이 배송지를 목록에 더한다. 이미 있는 배송지 · 가득 찬 목록이면 보내지 않는다
      addressBook !== null && saveAddress && !matchedAddress && !addressFull
        ? createAddressBody({ ...shipping, label: '' }, false)
        : undefined,
    );
  };

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={submit}
      className="grid gap-6 pt-6 md:pt-8"
    >
      {/* 머리글 · 만료 안내는 두 칸 위에 두어 오른쪽 주문 요약 위끝이 '품목 · 경고 확인' 카드 위끝과 맞게 한다 (2차 QA 19) */}
      <header className="grid gap-1">
        <h1 className="text-page">주문 확정</h1>
        <p className="text-body text-muted-foreground">
          견적서{' '}
          <span className="font-mono whitespace-nowrap tabular-nums">
            {quote.quoteNo}
          </span>
          {/* 몇 번째 견적인지는 견적서 번호로 충분해 쓰지 않는다 (2차 QA 17).
              끝난 기한은 아래 만료 안내와 겹쳐 빼고, 주문할 수 있을 때만 마감을 쓴다 */}
          {quote.expiresAt && !expired && (
            <>
              {' · '}
              {/* 휴대폰에서 날짜 중간이 끊기지 않게 마감은 한 덩어리로 줄을 바꾼다 */}
              <span className="whitespace-nowrap tabular-nums">
                {formatKstDeadline(quote.expiresAt)}까지 주문 가능
              </span>
            </>
          )}
        </p>
      </header>
      {expired && (
        <p className="rounded-card bg-warning-bg p-4 text-body text-warning">
          <Sentences text={EXPIRED_NOTICE} />
        </p>
      )}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        {/* 읽는 순서 = 누르는 순서: 품목 · 경고 확인 → 받는 분 · 배송 → (요약) → 동의 → 아래 바 주문 확정 */}
        <div className="grid min-w-0 content-start gap-6">
          <OrderItems
            quote={quote}
            names={names}
            warned={warned}
            total={warningCount}
            checked={checked}
            onToggle={toggle}
            onRenamed={onRenamed}
            disabled={placing || expired}
          />
          <OrderShippingFields
            values={shipping}
            errors={shippingErrors}
            disabled={placing || expired}
            owner={owner}
            onChange={(field, value) => changeShipping({ [field]: value })}
            onFill={changeShipping}
            onPickAddress={changeShipping}
            manualAddress={manualAddress}
            onManualAddress={startManualAddress}
            onOpenSaved={
              savedAddresses.length > 0
                ? () => setPickingAddress(true)
                : undefined
            }
          >
            {/* 목록에 없는 배송지일 때만 묻는다. 저장한 배송지를 골랐으면 다시 저장할 것이 없다 */}
            {addressBook !== null && !matchedAddress && (
              <div className="grid">
                <label className={cn(CHECK_LABEL, 'py-2')}>
                  <Checkbox
                    checked={saveAddress && !addressFull}
                    disabled={addressFull}
                    onChange={(event) => setSaveAddress(event.target.checked)}
                  />
                  이 배송지를 배송지 목록에 저장
                </label>
                {addressFull && (
                  <p className="text-label text-muted-foreground">
                    배송지는 {addressBook.limit}개까지 저장할 수 있어요. 내
                    정보에서 쓰지 않는 배송지를 삭제해주세요.
                  </p>
                )}
              </div>
            )}
          </OrderShippingFields>
          <AddressPickerDialog
            open={pickingAddress}
            addresses={savedAddresses}
            selectedId={matchedAddress?.addressId ?? null}
            onOpenChange={setPickingAddress}
            onPick={(address) => changeShipping(addressShipping(address))}
          />
        </div>

        {/* 넓은 화면에서는 금액 · 납기가 배송 칸을 적는 동안에도 보이게 오른쪽에서 따라 내려온다.
            휴대폰에서는 동의 앞에 와서 금액을 보고 '금액을 확인했어요'를 체크한다 */}
        <div className="grid content-start gap-4 xl:sticky xl:top-6 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:self-start">
          {/* 결제 안내 카드는 뺐다. 입금 계좌는 주문한 뒤 주문 상세(07)에서 알린다 (2차 QA 20) */}
          <OrderSummary quote={quote} totalRef={cardTotalRef} />
        </div>

        <fieldset
          disabled={placing || expired}
          className="grid rounded-card border border-border bg-card px-4 pt-4 pb-1 xl:col-start-1"
        >
          <legend className={`${LEGEND} mb-1`}>동의</legend>
          <label className={CHECK_LABEL}>
            <Checkbox
              checked={agreed}
              onChange={(event) => setAgreed(event.target.checked)}
            />
            {/* 경고는 위에서 하나씩 확인했으니 여기서 다시 묻지 않는다 */}
            [필수] 품목 · 수량 · 금액을 확인했어요
          </label>
          <PrivacyConsent
            items={SHIPPING_PRIVACY_ITEMS}
            label="배송 정보 수집 · 이용 내용 보기"
          >
            <label className={CHECK_LABEL}>
              <Checkbox
                id={consentId}
                name={consentId}
                checked={shippingAgreed}
                onChange={(event) => setShippingAgreed(event.target.checked)}
              />
              [필수] 배송 정보 수집 · 이용 동의
            </label>
          </PrivacyConsent>
          <label className={CHECK_LABEL}>
            <Checkbox
              checked={notifications}
              onChange={(event) => setNotifications(event.target.checked)}
            />
            [선택] 출력 시작 · 제작 완료 · 발송 알림 메일 받기
          </label>
        </fieldset>
      </div>

      {/* 내용은 본문 폭에 맞추고, 바탕 · 위 선만 화면 끝까지 칠한다(02 · 05 아래 바와 같은 border-image) (docs/ui-rules.md 2.5) */}
      <footer className="sticky bottom-0 z-10 grid gap-3 py-3 [border-image:linear-gradient(var(--color-border)_0_1px,var(--color-background)_0)_fill_0//0_100vmax] lg:flex lg:flex-wrap lg:items-center lg:gap-4">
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
        {/* 막힌 이유와 합계를 한 묶음으로 둬, 막힌 이유가 비어도 빈 줄 간격이 남지 않는다 */}
        <div className="grid min-w-0 lg:flex lg:flex-1 lg:items-center lg:justify-between lg:gap-4">
          {/* 실패 안내가 떠 있어도 아직 막힌 이유는 따로 보인다 */}
          <output
            id={noteId}
            className={cn(
              'block text-label text-warning',
              blocked && 'max-lg:mb-1',
            )}
          >
            {blocked && note}
          </output>
          {/* 넓은 화면에서 주문 요약 합계가 보이면 숨긴다(자리는 그대로). 휴대폰은 늘 둔다 */}
          <p
            className={cn(
              'flex items-baseline justify-between gap-3 lg:justify-end',
              barTotalClass(cardTotalSeen),
            )}
          >
            <span className="text-label text-muted-foreground">
              합계 · 부가세 포함
            </span>
            <Money
              amount={quote.summary.totalWithVat}
              className="text-title font-semibold"
            />
          </p>
        </div>
        <div className="flex flex-wrap gap-2 max-md:[&>*]:flex-1">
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

/** 경고 안내. 무료로 다시 만드는 경우를 먼저 알리고, 확인한 경고의 책임은 그 뒤에 둔다 (docs/erd.md 6.6 재제작) */
const WARNING_NOTE =
  '다른 이유로 출력에 실패하면 무료로 다시 만들어요. 확인한 경고 때문에 실패하면 다시 만드는 비용이 들고 납기가 늦어져요.';

/**
 * 품목 · 경고 확인. 품목 줄 바로 아래 그 품목의 경고(WARN)를 하나씩 체크하고, 모두 체크해야 주문을 확정할 수 있다
 * (docs/screens.md 1장 05-3). 경고를 고치려면 견적서의 조건 바꾸기(05-2)로 간다 (docs/ui-rules.md 3.14)
 */
function OrderItems({
  quote,
  names,
  warned,
  total,
  checked,
  onToggle,
  disabled,
  onRenamed,
}: Readonly<{
  quote: QuoteSheet;
  names: CatalogNames | null;
  warned: WarnedItem[];
  /** 파일 이름을 바꾼 뒤 견적서를 다시 읽는다 (4차 QA 8번) */
  onRenamed: () => void;
  /** 확인할 경고 수 */
  total: number;
  checked: ReadonlySet<string>;
  onToggle: (key: string, on: boolean) => void;
  disabled: boolean;
}>) {
  const byItem = new Map(warned.map((item) => [item.itemNo, item]));
  const done = checked.size >= total;
  return (
    <section
      aria-labelledby="order-items-title"
      className="grid gap-3 rounded-card border border-border bg-card p-4"
    >
      <div className="grid gap-1">
        <h2 id="order-items-title" className="text-title font-semibold">
          {total > 0 ? (
            <>
              품목 · 경고 확인{' '}
              <span
                className={cn(
                  'font-normal tabular-nums',
                  done ? 'text-success' : 'text-muted-foreground',
                )}
              >
                {checked.size} / {total}
              </span>
            </>
          ) : (
            <>
              제작 조건 · 품목{' '}
              <span className="font-normal text-muted-foreground">
                {quote.items.length}개
              </span>
            </>
          )}
        </h2>
        {total > 0 && (
          <p className="text-caption text-muted-foreground">
            <Sentences text={WARNING_NOTE} />
          </p>
        )}
      </div>
      <ul className="grid">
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
          const warnedItem = byItem.get(item.itemNo);
          return (
            <li
              key={item.itemNo}
              className="grid gap-1 border-t border-border py-3 first:border-t-0 first:pt-0 last:pb-0"
            >
              <div className="flex items-baseline justify-between gap-3">
                {/* 나눌 곳(_ · - · .)이 없는 긴 이름은 칸 끝에서 끊어 가로로 넘치지 않게 */}
                <p className="min-w-0 text-body [overflow-wrap:break-word]">
                  <span className="font-filename font-semibold">
                    <BreakableName name={itemTitle(item)} />
                  </span>
                  <RenameFileButton
                    name={item.file.name ?? itemTitle(item)}
                    fileId={item.file.fileId}
                    onRenamed={onRenamed}
                    className="mx-0.5 align-middle"
                  />{' '}
                  <span className="text-muted-foreground">
                    {parts.join(' · ')}
                  </span>
                </p>
                {item.price && (
                  <Money amount={item.price.lineTotal} className="text-body" />
                )}
              </div>
              {/* 경고는 확인만 한다. 조건을 바꾸려면 아래 바 '견적서로 돌아가기'로 간다 (2차 QA 추가 2) */}
              {warnedItem && (
                <fieldset disabled={disabled}>
                  <legend className="sr-only">
                    {warnedItem.title} 경고 확인
                  </legend>
                  <ul className="grid">
                    {warnedItem.warnings.map((warning) => (
                      <li key={warning.key}>
                        <WarningCheck
                          warning={warning}
                          checked={checked.has(warning.key)}
                          onToggle={onToggle}
                        />
                      </li>
                    ))}
                  </ul>
                </fieldset>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 경고 하나: 규칙 이름 (측정 · 기준)과 설명. 줄 전체를 누르는 영역으로 쓴다 */
function WarningCheck({
  warning,
  checked,
  onToggle,
}: Readonly<{
  warning: OrderWarning;
  checked: boolean;
  onToggle: (key: string, on: boolean) => void;
}>) {
  return (
    <label className={CHECK_LABEL}>
      <Checkbox
        checked={checked}
        onChange={(event) => onToggle(warning.key, event.target.checked)}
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
  );
}

/**
 * 합계(낼 돈, 맨 위에 크게) · 금액 구성 접기 · 납기. 주문하면 이 금액이 청구 금액이 된다.
 * 금액 줄은 견적서 · 주문 상세와 같은 순서 · 이름이다 (S15P31D110-333)
 */
function OrderSummary({
  quote,
  totalRef,
}: Readonly<{
  quote: QuoteSheet;
  /** 넓은 화면 아래 바가 이 합계가 보이는 동안 같은 금액을 숨긴다 */
  totalRef?: Ref<HTMLDivElement>;
}>) {
  const { summary, items } = quote;
  return (
    <section
      aria-labelledby="order-summary-title"
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id="order-summary-title" className="text-title font-semibold">
        주문 요약
      </h2>
      <TotalAmountRow
        ref={totalRef}
        label="합계"
        amount={summary.totalWithVat}
      />
      <AmountBreakdown
        itemsLabel={`품목 금액 합계 (${items.length}품목)`}
        itemsTotal={summary.itemsTotal}
        total={summary.total}
        vat={summary.vat}
      />
      <DueDates quote={quote} />
      <p className="text-caption text-muted-foreground">
        주문하면 이 조건과 금액 그대로 제작해요.
      </p>
    </section>
  );
}
