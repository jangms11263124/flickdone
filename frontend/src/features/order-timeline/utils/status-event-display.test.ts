import { describe, expect, it } from 'vitest';
import { statusEvent } from './test-status-events';
import {
  actorDisplay,
  eventNotes,
  eventResultDisplay,
  rollbackScope,
} from './status-event-display';

describe('상태 이벤트 표시', () => {
  it('처리 결과: 반영됨 · 재제작 되돌림 · 미반영(늦게 도착 · 중복)을 구분한다', () => {
    const applied = statusEvent(1);
    const rollback = statusEvent(2, { isRollback: true, fault: 'COMPANY' });
    const late = statusEvent(3, { applied: false, notAppliedReason: 'LATE' });
    const duplicate = statusEvent(4, {
      applied: false,
      notAppliedReason: 'DUPLICATE',
    });

    expect(eventResultDisplay(applied, 'customer').label).toBe('반영됨');
    expect(eventResultDisplay(rollback, 'customer').label).toBe('다시 만들기');
    expect(eventResultDisplay(rollback, 'operator').label).toBe(
      '재제작 되돌림',
    );
    expect(eventResultDisplay(late, 'customer').label).toBe(
      '미반영 · 늦게 도착',
    );
    expect(eventResultDisplay(duplicate, 'operator').label).toBe(
      '미반영 · 중복 보고',
    );
  });

  it('고객 화면은 글자만, 운영자 화면은 되돌림만 노랑으로 보인다 (docs/screens.md 5장 27번)', () => {
    const rollback = statusEvent(1, { isRollback: true, fault: 'CUSTOMER' });
    const late = statusEvent(2, { applied: false, notAppliedReason: 'LATE' });

    expect(eventResultDisplay(rollback, 'customer')).toMatchObject({
      tone: 'plain',
      icon: null,
    });
    expect(eventResultDisplay(rollback, 'operator').tone).toBe('warning');
    expect(eventResultDisplay(late, 'customer').tone).toBe('muted');
    expect(eventResultDisplay(late, 'operator').tone).toBe('neutral');
  });

  it('원인이 없는 미반영은 이유를 단정하지 않는다', () => {
    const unknown = statusEvent(1, { applied: false, notAppliedReason: null });

    expect(eventResultDisplay(unknown, 'customer').label).toBe('미반영');
    expect(eventNotes(unknown, 'customer')).toEqual([
      '주문 상태에는 반영하지 않은 기록이에요.',
    ]);
  });

  it('처리 주체: 운영자 화면은 요청 경로를 함께, 모르는 값은 코드 그대로 보인다', () => {
    const mes = statusEvent(1, { actorType: 'EXTERNAL', source: 'MES' });

    // 고객에게 '외부 시스템'은 무엇인지 알 수 없어 '제작 시스템'
    expect(actorDisplay(mes, 'customer')).toBe('제작 시스템');
    expect(actorDisplay(mes, 'operator')).toBe('외부 시스템 · MES');
    expect(actorDisplay(statusEvent(2, { actorType: null }), 'operator')).toBe(
      '—',
    );
    expect(
      actorDisplay(
        statusEvent(3, { actorType: 'AUDITOR' as never }),
        'customer',
      ),
    ).toBe('AUDITOR');
  });

  it('고객 귀책 되돌림은 범위 · 귀책 · 추가 청구 · 새 납기 · 사유를 순서대로 설명한다', () => {
    const rollback = statusEvent(1, {
      isRollback: true,
      fault: 'CUSTOMER',
      rollbackItemNos: ['ORD-261020-0003-01', 'ORD-261020-0003-03'],
      remakeChargeKrw: 84_000,
      remakeDueDate: '2026-11-14',
      reason: '경고 항목이 원인이에요.',
    });

    expect(eventNotes(rollback, 'operator')[0]).toBe('고객 귀책 · 품목 01, 03');
    // 고객 화면은 '귀책' 대신 돈 이야기, 품목 번호 대신 파일 이름 (S15P31D110-348)
    const names = new Map([
      ['ORD-261020-0003-01', 'bracket_v3.stl'],
      ['ORD-261020-0003-03', 'cover.stl'],
    ]);
    expect(eventNotes(rollback, 'customer', names)).toEqual([
      '추가 비용을 받고 다시 만들어요',
      '다시 만들 품목: bracket_v3.stl, cover.stl',
      '추가 청구 84,000원 (부가세 전)',
      '새 예상 납기 11월 14일 (토)',
      '사유: 경고 항목이 원인이에요.',
    ]);
    // 이름을 모르는 품목이 있으면 개수로
    expect(eventNotes(rollback, 'customer')[1]).toBe(
      '다시 만들 품목: 품목 2개',
    );
  });

  it('회사 귀책 되돌림은 청구와 납기 없이 귀책과 범위만 보인다', () => {
    const rollback = statusEvent(1, { isRollback: true, fault: 'COMPANY' });

    expect(eventNotes(rollback, 'operator')).toEqual(['회사 귀책 · 전 품목']);
    expect(rollbackScope(null)).toBe('전 품목');
    expect(eventNotes(rollback, 'customer')).toEqual([
      '저희 쪽 문제로 다시 만들어요 · 추가 비용은 없어요',
      '다시 만들 품목: 모든 품목',
    ]);
    // 품목 목록이 비어 오면 범위 줄을 두지 않는다
    expect(
      eventNotes({ ...rollback, rollbackItemNos: [] }, 'customer'),
    ).toEqual(['저희 쪽 문제로 다시 만들어요 · 추가 비용은 없어요']);
  });

  it('추가 청구가 0원이어도 청구 줄을 보인다', () => {
    const rollback = statusEvent(1, {
      isRollback: true,
      fault: 'CUSTOMER',
      remakeChargeKrw: 0,
      remakeDueDate: '2026-11-14',
    });

    expect(eventNotes(rollback, 'customer')).toContain(
      '추가 청구 0원 (부가세 전)',
    );
  });

  it('미반영 이유를 화면별 문구로 설명한다', () => {
    const late = statusEvent(1, { applied: false, notAppliedReason: 'LATE' });
    const duplicate = statusEvent(2, {
      applied: false,
      notAppliedReason: 'DUPLICATE',
    });

    expect(eventNotes(late, 'customer')[0]).toContain('늦게 도착');
    expect(eventNotes(late, 'operator')[0]).toContain('발생 시각');
    expect(eventNotes(duplicate, 'customer')[0]).toContain('한 번 더');
    expect(eventNotes(duplicate, 'operator')[0]).toContain('이미 반영된 보고');
  });

  it('설명할 것이 없으면 빈 목록이다', () => {
    expect(eventNotes(statusEvent(1), 'customer')).toEqual([]);
  });
});
