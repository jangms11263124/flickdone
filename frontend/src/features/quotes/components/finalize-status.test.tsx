// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FinalizeStatus, finalizeStatusKind } from './finalize-status';
import type { ReviewReason } from '../utils/review-reasons';

const NOTICE =
  '운영자가 확인 중입니다. 확인이 끝나면 견적 결과를 안내해 드려요.';

const reason = (
  code: ReviewReason['code'],
  more: Partial<ReviewReason> = {},
): ReviewReason => ({
  code,
  itemNo: null,
  ruleCode: null,
  threshold: null,
  limitKrw: null,
  ...more,
});

afterEach(cleanup);

describe('FinalizeStatus', () => {
  it('희망일이 예상 납기보다 빠른 사유는 그 태그로 보인다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비됨' }}
        review={{
          notice: NOTICE,
          itemNos: new Set(),
          reasons: [reason('DUE_DATE_TOO_SHORT')],
        }}
      />,
    );
    expect(screen.getByText('희망일이 예상 납기보다 빨라요')).toBeTruthy();
  });
  it('준비되지 않은 파일이 있으면 파일 준비 상태를 보인다', () => {
    render(
      <FinalizeStatus
        summary={{
          allReady: false,
          hasNote: true,
          text: '준비된 파일 1 / 2 · 분석이 끝날 때까지 기다려주세요',
        }}
        review={null}
      />,
    );
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(
      '준비된 파일 1 / 2 · 분석이 끝날 때까지 기다려주세요',
    );
    expect(status.className).not.toContain('sr-only');
  });

  it('모두 준비됐으면 견적 받기가 켜져 있어 읽는 사람에게만 알린다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 2 / 2' }}
        review={null}
      />,
    );
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('준비된 파일 2 / 2');
    expect(status.className).toContain('sr-only');
  });

  it('이대로 받으면 운영자 확인으로 가면 제목과 사유 태그만 보인다 (서버 설명은 두지 않는다, QA 88번)', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 2 / 2' }}
        review={{
          notice: NOTICE,
          itemNos: new Set([2]),
          reasons: [reason('MIN_WALL_UNCERTAIN', { itemNo: 2 })],
        }}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      '이대로 받으면 운영자 확인이 필요해요벽 두께를 정확히 재지 못했어요',
    );
  });

  it('여러 품목 · 견적 사유를 품목 이름 없이 태그로, 같은 문구는 한 번만, 둘을 넘으면 외 N개로 줄인다 (2026-11-19)', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 2 / 2' }}
        review={{
          notice: NOTICE,
          itemNos: new Set([1, 2]),
          reasons: [
            reason('HIGH_AMOUNT', { limitKrw: 3_000_000 }),
            reason('DFM_FAIL', {
              itemNo: 1,
              ruleCode: 'MIN_WALL',
              threshold: 0.4,
            }),
            reason('DFM_FAIL', { itemNo: 2, ruleCode: 'MESH_ERROR' }),
            reason('QUANTITY_LIMIT', { itemNo: 1 }),
            reason('QUANTITY_LIMIT', { itemNo: 2 }),
          ],
        }}
      />,
    );
    expect(
      screen.getAllByRole('listitem').map((tag) => tag.textContent),
    ).toEqual([
      '두께가 0.4mm보다 얇아요',
      '한 번에 만들기엔 양이 많아요',
      '외 2개',
    ]);
  });

  it('견적 받기를 눌렀는데 판정을 못 받았으면 한 번 더 누르면 받는다고 알린다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 2 / 2' }}
        review={null}
        checkFailed
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      '확인하지 못했어요. 한 번 더 누르면 바로 받아요.',
    );
  });

  it('모두 준비돼도 알릴 말(확인 실패 안내)이 있으면 보인다', () => {
    render(
      <FinalizeStatus
        summary={{
          allReady: true,
          hasNote: true,
          text: '준비된 파일 1 / 1 · 분석 상태를 확인하지 못한 파일은 견적을 받을 때 다시 확인해요',
        }}
        review={null}
      />,
    );
    expect(screen.getByRole('status').className).not.toContain('sr-only');
  });

  it('사유를 받지 못했으면 운영자가 확인할 내용이 있다는 태그 하나를 둔다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 1 / 1' }}
        review={{ notice: null, itemNos: new Set(), reasons: [] }}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      '이대로 받으면 운영자 확인이 필요해요운영자가 확인할 내용이 있어요',
    );
  });

  it('아래 바 자리를 정하는 className을 받는다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: false, hasNote: true, text: '준비된 파일 1 / 2' }}
        review={null}
        className="lg:row-start-3"
      />,
    );
    expect(screen.getByRole('status').className).toContain('lg:row-start-3');
  });
});

describe('finalizeStatusKind', () => {
  const ready = { allReady: true, hasNote: false, text: '준비된 파일 2 / 2' };
  const waiting = { allReady: false, hasNote: true, text: '준비된 파일 1 / 2' };

  it('운영자 확인이면 상자, 할 일 · 확인 실패가 있으면 글, 모두 준비되고 알릴 말이 없으면 읽는 사람에게만', () => {
    expect(
      finalizeStatusKind(ready, {
        notice: NOTICE,
        itemNos: new Set(),
        reasons: [],
      }),
    ).toBe('review');
    expect(finalizeStatusKind(waiting, null)).toBe('text');
    expect(finalizeStatusKind(ready, null, true)).toBe('text');
    expect(finalizeStatusKind({ ...ready, hasNote: true }, null)).toBe('text');
    expect(finalizeStatusKind(ready, null)).toBe('quiet');
  });
});
