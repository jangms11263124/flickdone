import { describe, expect, it } from 'vitest';
import { itemReviewReasons } from './review-reasons';

type Check = { ruleCode: string; verdict: 'PASS' | 'WARN' | 'FAIL' };
const item = (
  itemNo: number,
  verdict: 'PASS' | 'WARN' | 'FAIL' | null,
  checks: Check[],
) =>
  ({ itemNo, dfm: { verdict, checks } }) as unknown as Parameters<
    typeof itemReviewReasons
  >[0][number];

describe('itemReviewReasons (4차 QA 3번)', () => {
  it('검토 대상 품목의 제작 어려움 규칙을 고객 이름으로, 같은 이름은 한 번만', () => {
    const items = [
      item(1, 'FAIL', [
        { ruleCode: 'MESH_ERROR', verdict: 'FAIL' },
        { ruleCode: 'MIN_FEATURE', verdict: 'WARN' },
      ]),
      item(2, 'FAIL', [
        { ruleCode: 'MIN_WALL', verdict: 'FAIL' },
        { ruleCode: 'MESH_ERROR', verdict: 'FAIL' },
      ]),
      item(3, 'FAIL', [{ ruleCode: 'BUILD_VOLUME', verdict: 'FAIL' }]),
    ];
    expect(itemReviewReasons(items, new Set([1, 2]))).toEqual([
      '파일 형상 확인',
      '최소 벽 두께 확인',
    ]);
  });

  it('자동 검사를 끝내지 못한 품목(판정 없음)은 파일 분석 확인', () => {
    expect(itemReviewReasons([item(1, null, [])], new Set([1]))).toEqual([
      '파일 분석 확인',
    ]);
  });

  it('제작 검사로 이유를 알 수 없으면 빈 배열 (경고만 · 통과 · 수량 · 금액 등)', () => {
    const items = [
      item(1, 'WARN', [
        { ruleCode: 'MIN_WALL', verdict: 'PASS' },
        { ruleCode: 'MIN_FEATURE', verdict: 'WARN' },
      ]),
      item(2, 'FAIL', []),
    ];
    expect(itemReviewReasons(items, new Set([1, 2]))).toEqual([]);
  });
});
