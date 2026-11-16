import { describe, expect, it } from 'vitest';
import { itemReviewReasons } from './review-reasons';

type Check = { ruleCode: string; verdict: 'PASS' | 'WARN' | 'FAIL' };
type Status = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | null;
const item = (
  itemNo: number,
  verdict: 'PASS' | 'WARN' | 'FAIL' | null,
  checks: Check[],
  { materialCode = 'STD_GREY', status = 'SUCCEEDED' as Status } = {},
) =>
  ({
    itemNo,
    dfm: { verdict, checks },
    options: { materialCode },
    analysis: { status },
  }) as unknown as Parameters<typeof itemReviewReasons>[0][number];

describe('itemReviewReasons (4차 QA 3번)', () => {
  it('검토 대상 품목의 제작 어려움 규칙을 무엇이 문제인지 문장으로, 같은 문구는 한 번만', () => {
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
      '파일에 고칠 곳이 있어요',
      '너무 얇은 부분이 있어요',
    ]);
  });

  it('재질을 골랐고 분석이 끝났는데 판정이 없으면 자동으로 검사하지 못했다고 알린다', () => {
    for (const status of ['SUCCEEDED', 'FAILED', null] as const)
      expect(
        itemReviewReasons([item(1, null, [], { status })], new Set([1])),
      ).toEqual(['파일을 자동으로 검사하지 못했어요']);
  });

  it('재질이 없거나 분석 중이라 판정이 없는 품목은 제작 조건 확인 (!421 리뷰 P3)', () => {
    expect(
      itemReviewReasons(
        [item(1, null, [], { materialCode: null as unknown as string })],
        new Set([1]),
      ),
    ).toEqual(['제작 조건 확인']);
    for (const status of ['QUEUED', 'RUNNING'] as const)
      expect(
        itemReviewReasons([item(1, null, [], { status })], new Set([1])),
      ).toEqual(['제작 조건 확인']);
  });

  it('제작 검사로 이유를 알 수 없는 품목도 제 몫의 제작 조건 확인을 남긴다 (!421 리뷰 P4)', () => {
    const items = [
      item(1, 'FAIL', [{ ruleCode: 'MESH_ERROR', verdict: 'FAIL' }]),
      item(2, 'WARN', [
        { ruleCode: 'MIN_WALL', verdict: 'PASS' },
        { ruleCode: 'MIN_FEATURE', verdict: 'WARN' },
      ]),
      item(3, 'FAIL', []),
    ];
    expect(itemReviewReasons(items, new Set([1, 2, 3]))).toEqual([
      '파일에 고칠 곳이 있어요',
      '제작 조건 확인',
    ]);
    expect(itemReviewReasons(items, new Set([2]))).toEqual(['제작 조건 확인']);
  });
});
