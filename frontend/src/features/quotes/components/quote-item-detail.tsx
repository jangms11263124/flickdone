import { Fragment, type ReactNode, type Ref } from 'react';
import { DfmCheckBadge } from '@/components/status/status-badge';
import { Money, Quantity } from '@/components/ui/amount';
import { Sentences } from '@/components/ui/sentences';
import type { CatalogNames, QuoteSheetItem } from '../api/quote-sheet-api';
import {
  customerMeasureText,
  DFM_FAIL_UNLISTED,
  dfmRuleName,
  itemConditions,
  itemNoLabel,
  lineBreakdown,
} from '../utils/quote-sheet';
import { AMOUNT_ROW } from './quote-summary';

type QuoteItemDetailProps = {
  item: QuoteSheetItem;
  names: CatalogNames | null;
  /** 좁은 화면에서 품목을 고르면 이 제목으로 포커스를 옮긴다 */
  headingRef?: Ref<HTMLHeadingElement>;
};

/** 가운데: 고른 품목의 조건 · 단가 내역 · 제작 가능 여부 검사 */
export function QuoteItemDetail({
  item,
  names,
  headingRef,
}: QuoteItemDetailProps) {
  const conditions = itemConditions(item.options, names);
  const { quantity } = item.options;

  return (
    <section
      aria-labelledby="quote-item-title"
      className="grid min-w-0 content-start gap-6"
    >
      <div className="grid gap-1">
        <h2
          id="quote-item-title"
          ref={headingRef}
          tabIndex={-1}
          className="scroll-mt-4 text-title font-semibold [overflow-wrap:anywhere]"
        >
          {/* 품목 번호는 목록과 맞춰 보는 값이라 이름 앞에 옅게. 이름은 본문 글꼴로 줄여 제목(h1)과 겨루지 않게 한다 */}
          <span className="font-mono font-normal text-muted-foreground tabular-nums">
            {itemNoLabel(item.itemNo)}
          </span>{' '}
          <BreakableName name={item.file.name ?? '이름 없는 파일'} />
        </h2>
        <p className="text-body text-muted-foreground">
          {conditions.join(' · ')}
          {quantity !== null && (
            <>
              {conditions.length > 0 && ' · '}
              <Quantity value={quantity} />
            </>
          )}
        </p>
      </div>
      <PriceBreakdown item={item} />
      <DfmChecks item={item} />
    </section>
  );
}

/**
 * 띄어쓰기 없는 파일 이름이 낱말 중간(moun|t_bracket)에서 끊기지 않게 _ · - · . 뒤에 줄바꿈 자리를 둔다.
 * 그 자리로도 안 들어가는 긴 조각만 overflow-wrap:anywhere로 끊는다
 */
function BreakableName({ name }: { name: string }) {
  // 뒤를 보는 정규식(?<=)은 iOS 16.3 이하 사파리에서 문법 오류라 쓰지 않는다
  const parts = name.match(/[^_\-.]*[_\-.]|[^_\-.]+$/g) ?? [name];
  return parts.map((part, index) => (
    // 이름 조각은 바뀌지 않는 목록이라 순서를 key로 쓴다
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

type PriceRowProps = {
  label: string;
  /** 식의 기호 (×, −, +). 화면 읽기 프로그램은 label로 읽는다 */
  sign?: string;
  caption?: string;
  children: ReactNode;
};

/** 오른쪽 견적 금액과 같은 한 줄 (왼쪽 이름 · 오른쪽 금액) */
function PriceRow({ label, sign, caption, children }: PriceRowProps) {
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
function PriceBreakdown({ item }: { item: QuoteSheetItem }) {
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
}: {
  item: QuoteSheetItem;
  price: NonNullable<QuoteSheetItem['price']>;
}) {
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
        {line.discount !== null && (
          <PriceRow
            label="수량 할인"
            sign="−"
            caption={
              line.discountPercent > 0
                ? `${line.discountPercent}% 할인`
                : '할인 없음'
            }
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
            품목 금액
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

/**
 * 규칙별 판정 · 측정값 · 기준값 · 설명 (docs/screens.md 5장 4번 · 9번). 밀폐 공동처럼 있다 · 없다로 재는 규칙은 측정 줄이 없다.
 * 규칙이 비었는데 판정이 제작 어려움이면 '문제 없음'이 아니라 06과 같은 한 줄을 보인다 (docs/ui-rules.md 5.12).
 * 견적을 받은 뒤 몇 초 안에 설명이 AI 문구로 바뀌면(변경 신호로 다시 읽기) 같은 줄의 글만 바꾼다. 출처는 따로 표시하지 않는다 (docs/ui-rules.md 5.10)
 */
function DfmChecks({ item }: { item: QuoteSheetItem }) {
  const { verdict, checks } = item.dfm;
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
        제작 가능 여부 검사
      </h3>
      {checks.length === 0 ? (
        <p className="text-body text-muted-foreground">
          <Sentences
            text={
              verdict === null
                ? '자동으로 검사하지 못했어요. 운영자가 확인해요.'
                : failUnlisted
                  ? DFM_FAIL_UNLISTED
                  : '확인할 문제가 없어요.'
            }
          />
        </p>
      ) : (
        <>
          {failUnlisted && (
            <p className="text-body text-muted-foreground">
              {DFM_FAIL_UNLISTED}
            </p>
          )}
          <ul className="divide-y divide-border">
            {checks.map((check, index) => {
              const measure = customerMeasureText(check);
              return (
                <li
                  key={`${check.ruleCode}-${index}`}
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <DfmCheckBadge verdict={check.verdict} icon={null} />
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
