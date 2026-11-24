import { RotateCcw } from 'lucide-react';
import type {
  StatusAudience,
  StatusDisplay,
} from '@/components/status/status-display';
import { formatMoney, formatMonthDay } from '@/lib/format';
import { formatDate } from '@/lib/format-date';
import type {
  ActorType,
  NotAppliedReason,
  RemakeFault,
  StatusEvent,
} from '../types';

const ACTOR_LABEL: Record<ActorType, string> = {
  CUSTOMER: '고객',
  OPERATOR: '운영자',
  SYSTEM: '시스템',
  EXTERNAL: '외부 시스템',
};
const FAULT_LABEL: Record<RemakeFault, string> = {
  COMPANY: '회사 귀책',
  CUSTOMER: '고객 귀책',
};
// 고객 화면은 '귀책' 대신 누구 사정인지와 돈 이야기를 고객의 말로 (S15P31D110-348)
const CUSTOMER_FAULT_LABEL: Record<RemakeFault, string> = {
  COMPANY: '저희 쪽 문제로 다시 만들어요 · 추가 비용은 없어요',
  CUSTOMER: '추가 비용을 받고 다시 만들어요',
};
/** 재제작 단계 옆 작은 글. 운영자 화면은 '재제작으로 되돌림', 고객 화면은 '다시 만들기' */
export function rollbackTag(audience: StatusAudience) {
  return audience === 'operator' ? '재제작으로 되돌림' : '다시 만들기';
}
const NOT_APPLIED_LABEL: Record<NotAppliedReason, string> = {
  LATE: '미반영 · 늦게 도착',
  DUPLICATE: '미반영 · 중복 보고',
};

// 명세에 없는 값이 와도 화면이 깨지지 않게 코드 그대로 보인다 (status-display.ts와 같은 방침)
function labelOf<K extends string>(map: Record<K, string>, key: string) {
  return Object.hasOwn(map, key) ? map[key as K] : key;
}

/**
 * 처리 주체. 운영자 화면은 요청 경로(WEB·MES)를 함께 보인다. 작업자 개인은 응답에 없다.
 * 고객에게 '외부 시스템'은 무엇인지 알 수 없어 제작 현장의 시스템이라는 뜻으로 '제작 시스템'이라 쓴다.
 */
export function actorDisplay(event: StatusEvent, audience: StatusAudience) {
  if (event.actorType === null) return '—';
  if (audience === 'customer' && event.actorType === 'EXTERNAL') {
    return '제작 시스템';
  }
  const actor = labelOf(ACTOR_LABEL, event.actorType);
  return audience === 'operator' ? `${actor} · ${event.source}` : actor;
}

/**
 * 이벤트가 주문 상태에 어떻게 쓰였는지. 표에서 배지 한 칸으로 보인다.
 * 고객 화면은 글자만(5장 27번), 운영자 화면은 되돌림만 노랑으로 눈에 띄게 한다.
 */
export function eventResultDisplay(
  event: StatusEvent,
  audience: StatusAudience,
): StatusDisplay {
  const operator = audience === 'operator';
  if (!event.applied) {
    return {
      label: event.notAppliedReason
        ? labelOf(NOT_APPLIED_LABEL, event.notAppliedReason)
        : '미반영',
      tone: operator ? 'neutral' : 'muted',
      icon: null,
    };
  }
  if (event.isRollback) {
    return operator
      ? { label: '재제작 되돌림', tone: 'warning', icon: RotateCcw }
      : { label: '다시 만들기', tone: 'plain', icon: null };
  }
  return { label: '반영됨', tone: operator ? 'neutral' : 'muted', icon: null };
}

function notAppliedNote(
  reason: NotAppliedReason | null,
  audience: StatusAudience,
) {
  const operator = audience === 'operator';
  if (reason === 'LATE') {
    return operator
      ? '발생 시각이 마지막 반영 시각보다 이른 보고라 주문 상태에 반영하지 않았어요.'
      : '제작 장비의 보고가 늦게 도착해서 주문 상태에는 반영하지 않았어요.';
  }
  if (reason === 'DUPLICATE') {
    return operator
      ? '이미 반영된 보고가 다시 와서 주문 상태에 반영하지 않았어요.'
      : '같은 내용이 한 번 더 도착해서 주문 상태에는 반영하지 않았어요.';
  }
  return '주문 상태에는 반영하지 않은 기록이에요.';
}

// 품목 번호는 전체 문자열(ORD-…-NN)로 오므로 끝 번호만 보인다
function itemSuffix(itemNo: string) {
  return itemNo.slice(itemNo.lastIndexOf('-') + 1);
}

/** 재제작할 품목. null이면 전 품목 (docs/erd.md order_status_events.rollback_item_nos) */
export function rollbackScope(itemNos: readonly string[] | null) {
  return itemNos === null
    ? '전 품목'
    : `품목 ${itemNos.map(itemSuffix).join(', ')}`;
}

/**
 * 고객 화면의 재제작 범위. 고객 화면은 품목 번호를 보이지 않아(order-items-card) 파일 이름으로 쓴다.
 * 이름을 모르는 품목이 있으면 '품목 N개', 전 품목이면 '모든 품목'
 */
function customerRollbackScope(
  itemNos: readonly string[] | null,
  itemNames: ReadonlyMap<string, string> | undefined,
) {
  if (itemNos === null) return '모든 품목';
  const names = itemNos.map((itemNo) => itemNames?.get(itemNo));
  return names.every((name) => name !== undefined)
    ? names.join(', ')
    : `품목 ${itemNos.length}개`;
}

/**
 * 시각·상태 말고 이벤트에 딸린 설명: 반영되지 않은 이유, 재제작 귀책·범위·청구·납기, 사유.
 * itemNames(품목 번호 → 파일 이름)는 고객 화면이 재제작 범위를 파일 이름으로 쓸 때만 쓴다
 */
export function eventNotes(
  event: StatusEvent,
  audience: StatusAudience,
  itemNames?: ReadonlyMap<string, string>,
): string[] {
  const notes: string[] = [];
  if (!event.applied) {
    notes.push(notAppliedNote(event.notAppliedReason, audience));
  }
  if (event.isRollback) {
    notes.push(
      ...rollbackScopeNotes(event, audience, itemNames),
      ...remakeNotes(event, audience),
    );
  }
  if (event.reason) notes.push(`사유: ${event.reason}`);
  return notes;
}

/** 재제작 귀책 · 범위. 고객 화면은 귀책과 범위를 따로 두고, 운영 화면은 한 줄로 잇는다 */
function rollbackScopeNotes(
  event: StatusEvent,
  audience: StatusAudience,
  itemNames: ReadonlyMap<string, string> | undefined,
): string[] {
  if (audience !== 'customer') {
    const fault = event.fault ? labelOf(FAULT_LABEL, event.fault) : null;
    return [
      [fault, rollbackScope(event.rollbackItemNos)].filter(Boolean).join(' · '),
    ];
  }
  const notes: string[] = [];
  if (event.fault) notes.push(labelOf(CUSTOMER_FAULT_LABEL, event.fault));
  // 품목 목록이 비어 오면(명세 밖) 범위 줄을 두지 않는다
  if (event.rollbackItemNos === null || event.rollbackItemNos.length > 0) {
    notes.push(
      `다시 만들 품목: ${customerRollbackScope(event.rollbackItemNos, itemNames)}`,
    );
  }
  return notes;
}

/** 재제작 추가 청구 · 새 예상 납기 */
function remakeNotes(event: StatusEvent, audience: StatusAudience): string[] {
  const notes: string[] = [];
  if (event.remakeChargeKrw !== null) {
    // 고객 화면은 '공급가' 대신 '부가세 전'이라 쓴다 (S15P31D110-326)
    const basis = audience === 'operator' ? '공급가' : '부가세 전';
    notes.push(`추가 청구 ${formatMoney(event.remakeChargeKrw)} (${basis})`);
  }
  if (event.remakeDueDate !== null) {
    const due =
      audience === 'operator'
        ? formatMonthDay(event.remakeDueDate)
        : formatDate(event.remakeDueDate);
    notes.push(`새 예상 납기 ${due}`);
  }
  return notes;
}
