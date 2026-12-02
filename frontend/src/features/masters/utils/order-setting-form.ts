import type { OrderSetting } from '../api/masters-api';

/**
 * 결제 확인 후 자동 제작 대기(ORDER). 항목은 `auto_queue_on_paid` 하나뿐이고(docs/erd.md 8.3) 서버 기본값은 꺼짐(false)이다.
 * 켜면 주문 대금 입금을 확인하는 같은 요청에서 조건에 맞는 주문을 시스템이 제작 대기(QUEUED)까지 넘긴다(docs/api.md 7·8장).
 */
export type OrderSettingForm = { autoQueue: boolean };

export type OrderSettingField = 'autoQueue';
export type OrderSettingErrors = Partial<Record<OrderSettingField, string>>;

export const ORDER_FIELD_LABEL: Record<OrderSettingField, string> = {
  autoQueue: '결제 확인 후 자동 제작 대기',
};

export function orderSettingToForm(setting: OrderSetting): OrderSettingForm {
  return { autoQueue: setting.auto_queue_on_paid };
}

export type OrderSettingResult =
  { ok: true; value: OrderSetting } | { ok: false; errors: OrderSettingErrors };

/** 입력을 서버 형식으로 바꾼다. 검사할 입력 범위가 없어 늘 통과한다(켜짐·꺼짐 둘 다 올바른 값) */
export function validateOrderSettingForm(
  form: OrderSettingForm,
  initial: OrderSetting,
): OrderSettingResult {
  return {
    ok: true,
    value: { ...initial, auto_queue_on_paid: form.autoQueue },
  };
}

export function changedOrderSettingFields(
  form: OrderSettingForm,
  initial: OrderSettingForm,
): OrderSettingField[] {
  return form.autoQueue === initial.autoQueue ? [] : ['autoQueue'];
}

/** 서버 필드 이름 → 입력 칸 (서버 오류 경로 연결용) */
export const ORDER_SERVER_FIELDS = {
  auto_queue_on_paid: 'autoQueue',
} as const satisfies Record<string, OrderSettingField>;
