import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { patchQuote } from '@/features/quotes/api/quotes-api';
import { tomorrow } from '@/features/quotes/utils/due-date';

/**
 * '다시 견적 받기' 창의 희망 수령일 (QA 106, 2026-11-13). 02 제작 조건의 희망 수령일과 같은 달력(DatePicker)이다.
 * 다시 견적(POST /orders/{orderNo}/reorder)은 원래 주문의 희망 납기를 옮기지 않아(docs/api.md 7장) 여기서 새로 고른다.
 * 비워 두면 02에서 고르거나 가장 빠르게 만든다
 */
export function RequoteDueField({
  value,
  onChange,
  disabled,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
}) {
  return (
    <Field label="희망 수령일" description="비워 두면 가장 빠르게 만들어요">
      <DatePicker
        value={value}
        min={tomorrow()}
        placeholder="날짜 고르기"
        clearLabel="비우기"
        onValueChange={onChange}
        disabled={disabled}
      />
    </Field>
  );
}

/**
 * 새로 만든 견적에 고른 희망 수령일을 넣는다 (PATCH /quotes/{quoteNo}).
 * 견적은 이미 만들어져 실패해도 다시 만들지 않고 넘어간다. 02 제작 조건에서 같은 칸으로 다시 고를 수 있다
 */
export async function applyRequoteDueDate(
  quoteNo: string,
  dueDate: string | null,
) {
  if (!dueDate) return;
  try {
    await patchQuote(quoteNo, { requestedDueDate: dueDate });
  } catch {
    // 넘어간다(위 설명)
  }
}
