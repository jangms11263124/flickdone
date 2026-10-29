import * as React from 'react';
import { formatMoney, formatQuantity, type Currency } from '@/lib/format';
import { cn } from '@/lib/utils';

type SpanProps = Omit<React.ComponentProps<'span'>, 'children'>;

type MoneyProps = SpanProps & {
  amount: number;
  currency?: Currency;
};

/** 금액 '84,000원'. 숫자 폭을 고정(tabular-nums)해 표에서 자리가 맞고, 숫자와 '원' 사이에서 줄을 바꾸지 않는다 */
function Money({ amount, currency, className, ...props }: MoneyProps) {
  return (
    <span
      data-slot="money"
      className={cn('whitespace-nowrap tabular-nums', className)}
      {...props}
    >
      {formatMoney(amount, currency)}
    </span>
  );
}

type QuantityProps = SpanProps & { value: number };

/** 수량 '10개' (tabular-nums) */
function Quantity({ value, className, ...props }: QuantityProps) {
  return (
    <span
      data-slot="quantity"
      className={cn('whitespace-nowrap tabular-nums', className)}
      {...props}
    >
      {formatQuantity(value)}
    </span>
  );
}

export { Money, Quantity };
