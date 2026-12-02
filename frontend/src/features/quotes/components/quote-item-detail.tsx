import type { ReactNode, Ref } from 'react';
import { DfmCheckBadge } from '@/components/status/status-badge';
import { Money, Quantity } from '@/components/ui/amount';
import { BreakableName } from '@/components/ui/breakable-name';
import { Sentences } from '@/components/ui/sentences';
import type { QuoteSheetItem } from '../api/quote-sheet-api';
import {
  customerMeasureText,
  DFM_FAIL_UNLISTED,
  dfmRuleName,
  itemNoLabel,
  lineBreakdown,
} from '../utils/quote-sheet';
import { AMOUNT_ROW } from './amount-rows';

type QuoteItemDetailProps = {
  item: QuoteSheetItem;
  /** 좁은 화면에서 품목을 고르면 이 제목으로 포커스를 옮긴다 */
  headingRef?: Ref<HTMLHeadingElement>;
};

/**
 * 가운데: 고른 품목의 단가 내역 · 제작 전 확인할 점(통과만 있으면 두지 않는다).
 * 품목 이름 · 조건은 왼쪽 품목 카드와 같아 되풀이하지 않는다(2026-11-13 치형). 제목은 목록과 상세가 위아래로 쌓이는 좁은 화면에만 보여
 * 골라서 내려온 상세가 어느 품목인지 알리고, 넓은 화면은 화면 읽기 프로그램에만 둔다(고르면 포커스를 옮기는 자리)
 */
export function QuoteItemDetail({
  item,
  headingRef,
}: Readonly<QuoteItemDetailProps>) {
  return (
    <section
      aria-labelledby="quote-item-title"
      className="grid min-w-0 content-start gap-6"
    >
      <h2
        id="quote-item-title"
        ref={headingRef}
        tabIndex={-1}
        className="scroll-mt-4 text-title font-semibold [overflow-wrap:anywhere] lg:sr-only"
      >
        {/* 품목 번호는 목록과 맞춰 보는 값이라 이름 앞에 옅게. 이름은 본문 글꼴로 줄여 제목(h1)과 겨루지 않게 한다 */}
        <span className="font-mono font-normal text-muted-foreground tabular-nums">
          {itemNoLabel(item.itemNo)}
        </span>{' '}
        <BreakableName name={item.file.name ?? '이름 없는 파일'} />
      </h2>
      <PriceBreakdown item={item} />
      <DfmChecks item={item} />
    </section>
  );
}

type PriceRowProps = {
  label: string;
  /** 식의 기호 (×, −, +). 화면 읽기 프로그램은 label로 읽는다 */
  sign?: string;
  caption?: string;
  children: ReactNode;
};

/** 오른쪽 견적 금액과 같은 한 줄 (왼쪽 이름 · 오른쪽 금액) */
function PriceRow({ label, sign, caption, children }: Readonly<PriceRowProps>) {
  return (
    <div className={AMOUNT_ROW}>
      <dt className="text-muted-foreground">
        {label}
        {caption && <span className="block text-caption">{caption}</span>}
      </dt>
      <dd>
        {sign && (
          <span aria-hidden="true" className="mr-1 text-muted-foreground">
            {sign}
          </span>
        )}
        {children}
      </dd>
    </div>
  );
}

/**
 * 단가 × 수량 − 수량 할인 + 후처리 = 품목 금액을 영수증처럼 위에서 아래로. 원가 · 마진 · 보정 계수는 보이지 않는다 (docs/screens.md 5장 2번).
 * 와이어프레임의 칸 모양은 넓이에 따라 식이 두 줄로 끊겨 한 줄씩 쌓는다 (5장 24번)
 */
function PriceBreakdown({ item }: Readonly<{ item: QuoteSheetItem }>) {
  return (
    <section
      aria-labelledby="price-breakdown-title"
      className="grid gap-3 rounded-card border border-border bg-card p-4"
    >
      <h3 id="price-breakdown-title" className="text-title font-semibold">
        단가 내역
      </h3>
      {item.price ? (
        <PriceRows item={item} price={item.price} />
      ) : (
        <p className="text-body text-muted-foreground">
          <Sentences text="이 품목은 자동으로 금액을 내지 못했어요. 운영자가 확인한 뒤 금액을 알려드려요." />
        </p>
      )}
    </section>
  );
}

function PriceRows({
  item,
  price,
}: Readonly<{
  item: QuoteSheetItem;
  price: NonNullable<QuoteSheetItem['price']>;
}>) {
  const line = lineBreakdown(price, item.options.quantity);
  return (
    <>
      <dl className="grid gap-2 text-body">
        <PriceRow label="단가">
          <Money amount={line.unitPrice} />
        </PriceRow>
        {line.quantity !== null && (
          <PriceRow label="수량" sign="×">
            <Quantity value={line.quantity} />
          </PriceRow>
        )}
        {/* 할인이 없으면 줄을 두지 않는다. 수량마다 단가가 바뀌는데 '할인 없음'이 보여 헷갈렸다 (QA) */}
        {line.discount !== null && line.discountPercent > 0 && (
          <PriceRow
            label="수량 할인"
            sign="−"
            caption={`${line.discountPercent}% 할인`}
          >
            <Money amount={line.discount} />
          </PriceRow>
        )}
        <PriceRow label="후처리" sign="+" caption="품목마다 한 번">
          <Money amount={line.finishing} />
        </PriceRow>
        <div className={`${AMOUNT_ROW} mt-1 border-t border-border pt-3`}>
          {/* 고객 화면에서 부가세 전 금액은 여기 · 견적 금액 · 금액 자세히에만 있어 기준을 붙인다 (S15P31D110-330) */}
          <dt className="font-semibold">
            품목 금액{/* 띄우지 않고 붙인다 */}
            <span className="block text-caption font-normal text-muted-foreground">
              부가세 전
            </span>
          </dt>
          <dd className="font-semibold">
            <Money amount={line.total} />
          </dd>
        </div>
      </dl>
      {item.pricingSource === 'MANUAL' && (
        <p className="text-caption text-muted-foreground">
          운영자가 확인해 정한 금액이에요.
        </p>
      )}
    </>
  );
}

/** 비어 있는 목록 대신 보일 한 줄. 통과(PASS)만 있는 품목은 카드를 두지 않아 여기에 오지 않는다 */
function emptyChecksText(verdict: QuoteSheetItem['dfm']['verdict']) {
  if (verdict === null) return '자동으로 검사하지 못했어요. 운영자가 확인해요.';
  if (verdict === 'FAIL') return DFM_FAIL_UNLISTED;
  return '확인할 점이 있어요.';
}

/**
 * 제작 전 확인할 점: 통과(PASS)가 아닌 규칙의 판정 · 측정값 · 기준값 · 설명 (docs/screens.md 5장 4번 · 9번, docs/ui-rules.md 4.6).
 * 통과한 규칙은 줄을 두지 않고, 통과만 있는 품목은 카드를 두지 않는다. 품목 목록이 통과 품목에 배지를 달지 않는 것과 같게,
 * 이 카드가 보이면 그 품목에 확인할 것이 있다는 뜻이다(자동 검사를 품질 보증처럼 읽지 않게, S15P31D110-448).
 * 밀폐 공동처럼 있다 · 없다로 재는 규칙은 측정 줄이 없다.
 * 규칙이 비었는데 판정이 제작 어려움이면 '문제 없음'이 아니라 06과 같은 한 줄을 보인다 (docs/ui-rules.md 5.12).
 * 견적을 받은 뒤 몇 초 안에 설명이 AI 문구로 바뀌면(변경 신호로 다시 읽기) 같은 줄의 글만 바꾼다. 출처는 따로 표시하지 않는다 (docs/ui-rules.md 5.10)
 */
function DfmChecks({ item }: Readonly<{ item: QuoteSheetItem }>) {
  const { verdict } = item.dfm;
  // 명세에 없는 판정은 통과가 아니라 운영자 확인으로 보이므로 남긴다
  const checks = item.dfm.checks.filter((check) => check.verdict !== 'PASS');
  if (verdict === 'PASS' && checks.length === 0) return null;
  // 06과 같게, 판정은 제작 어려움인데 그 규칙이 없으면 목록 위에 한 줄로 알린다 (docs/ui-rules.md 5.12)
  const failUnlisted =
    verdict === 'FAIL' && !checks.some((check) => check.verdict === 'FAIL');
  return (
    <section
      aria-labelledby="dfm-title"
      className="grid gap-3 rounded-card border border-border bg-card p-4"
    >
      {/* 판정은 규칙 줄마다 있어 제목 옆에 되풀이하지 않는다 (docs/screens.md 5장 4번) */}
      <h3 id="dfm-title" className="text-title font-semibold">
        제작 전 확인할 점
      </h3>
      {checks.length === 0 ? (
        <p className="text-body text-muted-foreground">
          <Sentences text={emptyChecksText(verdict)} />
        </p>
      ) : (
        <>
          {failUnlisted && (
            <p className="text-body text-muted-foreground">
              {DFM_FAIL_UNLISTED}
            </p>
          )}
          {/* 판정 칸 너비를 모든 줄에서 같게(subgrid) 두어 이름이 한 세로줄에 서고, 판정은 이름 줄 글자선에 맞춘다 (docs/ui-rules.md 4.6) */}
          <ul className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 divide-y divide-border">
            {checks.map((check, index) => {
              const measure = customerMeasureText(check);
              return (
                <li
                  key={`${check.ruleCode}-${index}`}
                  className="col-span-2 grid grid-cols-subgrid items-baseline py-3 first:pt-0 last:pb-0"
                >
                  <DfmCheckBadge
                    verdict={check.verdict}
                    ackRequired={check.ackRequired}
                    appearance="checklist"
                  />
                  <div className="grid gap-1">
                    <p className="text-label font-semibold">
                      {dfmRuleName(check.ruleCode)}
                    </p>
                    {measure && (
                      <p className="text-caption text-muted-foreground tabular-nums">
                        {measure}
                      </p>
                    )}
                    {check.explanation && (
                      <p className="text-caption text-muted-foreground">
                        <Sentences text={check.explanation} />
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
