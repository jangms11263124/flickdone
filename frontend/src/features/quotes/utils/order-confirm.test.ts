import { describe, expect, it } from 'vitest';
import { confirmBlockedNote, orderWarnings } from './order-confirm';
import { dfmCheck, sheetItem } from './test-quote-sheet';

describe('orderWarnings', () => {
  it('경고(WARN)만 품목별로 모으고, 경고 없는 품목은 제목만 둔다', () => {
    const { warned, clean } = orderWarnings([
      sheetItem(1, [
        dfmCheck({
          ruleCode: 'MIN_WALL',
          measured: 0.5,
          threshold: 0.6,
          explanation: '휘거나 깨질 수 있어요',
        }),
        dfmCheck({ ruleCode: 'BUILD_VOLUME', verdict: 'PASS' }),
        dfmCheck({ ruleCode: 'OVERHANG', measured: 0.34, threshold: 0.3 }),
      ]),
      sheetItem(2, [dfmCheck({ verdict: 'PASS' })]),
      sheetItem(3),
    ]);

    expect(warned).toEqual([
      {
        itemNo: 1,
        title: '01 part-1.stl',
        warnings: [
          {
            key: '1:0',
            rule: '최소 벽 두께',
            measure: '측정 0.5 mm · 기준 0.6 mm',
            explanation: '휘거나 깨질 수 있어요',
          },
          {
            key: '1:2',
            rule: '과다 서포트',
            measure: '측정 34% · 기준 30%',
            explanation: '',
          },
        ],
      },
    ]);
    expect(clean).toEqual(['02 part-2.stl', '03 part-3.stl']);
  });
});

describe('confirmBlockedNote', () => {
  it('남은 경고 → 주문 내용 확인 → 배송 정보 동의 순서로 안내하고, 다 되면 null', () => {
    const all = { remaining: 0, agreed: true, shippingAgreed: true };
    expect(confirmBlockedNote({ ...all, remaining: 1, agreed: false })).toBe(
      '경고 1개를 더 확인하면 주문을 확정할 수 있어요.',
    );
    expect(
      confirmBlockedNote({ ...all, agreed: false, shippingAgreed: false }),
    ).toBe('주문 내용을 확인했다고 체크해주세요.');
    expect(confirmBlockedNote({ ...all, shippingAgreed: false })).toBe(
      '배송 정보 수집 · 이용에 동의해주세요.',
    );
    expect(confirmBlockedNote(all)).toBeNull();
  });
});
