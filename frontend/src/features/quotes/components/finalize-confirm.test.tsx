// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FinalizeConfirm } from './finalize-confirm';
import type { ReviewReason } from '../utils/review-reasons';

afterEach(cleanup);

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

const NAMES: Record<number, string> = { 1: 'bracket.stl', 2: 'cover.stl' };

function renderConfirm(
  reasons: ReviewReason[] | null = [
    reason('MIN_WALL_UNCERTAIN', { itemNo: 1 }),
  ],
  itemCount = 1,
) {
  const onOpenChange = vi.fn();
  const onConfirm = vi.fn();
  render(
    <FinalizeConfirm
      open
      onOpenChange={onOpenChange}
      onConfirm={onConfirm}
      reasons={reasons}
      itemCount={itemCount}
      nameOf={(itemNo) => NAMES[itemNo]}
    />,
  );
  return { onOpenChange, onConfirm };
}

const tagsOf = (name: string) =>
  screen
    .getAllByRole('list', { name })
    .flatMap((list) => [...list.children].map((li) => li.textContent));

describe('FinalizeConfirm', () => {
  it('받으면 검토 중에는 고칠 수 없다는 것을 알리고, 조건 고치기에 먼저 포커스를 둔다', () => {
    renderConfirm();
    const dialog = screen.getByRole('dialog', {
      name: '운영자 확인이 필요해요',
    });
    expect(dialog.textContent).toContain(
      '확인하는 동안에는 견적을 고칠 수 없어요. 결과는 메일로 알려드릴게요.',
    );
    expect(document.activeElement?.textContent).toBe('조건 고치기');
  });

  it('왜 확인이 필요한지 사유 태그를 보인다. 품목이 하나면 이름 없이', () => {
    renderConfirm([
      reason('MIN_WALL_UNCERTAIN', { itemNo: 1 }),
      reason('HIGH_AMOUNT', { limitKrw: 3_000_000 }),
    ]);
    expect(tagsOf('운영자 확인 사유')).toEqual([
      '벽 두께를 정확히 재지 못했어요',
      '부가세 전 300만 원 이상이라 검토가 필요해요',
    ]);
    expect(screen.queryByText('bracket.stl')).toBeNull();
  });

  it('품목이 둘 이상이면 품목 이름 아래 그 품목의 태그, 견적 전체 사유는 견적 전체 아래', () => {
    renderConfirm(
      [
        reason('DUE_DATE_TOO_SHORT'),
        reason('QUANTITY_LIMIT', { itemNo: 2 }),
        reason('DFM_FAIL', { itemNo: 1, ruleCode: 'MIN_WALL', threshold: 0.4 }),
      ],
      2,
    );
    expect(tagsOf('bracket.stl 운영자 확인 사유')).toEqual([
      '두께가 0.4mm보다 얇아요',
    ]);
    expect(tagsOf('cover.stl 운영자 확인 사유')).toEqual([
      '한 번에 만들기엔 양이 많아요',
    ]);
    expect(tagsOf('견적 전체 운영자 확인 사유')).toEqual([
      '희망일이 예상 납기보다 빨라요',
    ]);
  });

  it('사유를 받지 못했으면(409 details 없음) 운영자가 확인할 내용이 있다는 태그를 둔다', () => {
    renderConfirm(null);
    expect(tagsOf('운영자 확인 사유')).toEqual([
      '운영자가 확인할 내용이 있어요',
    ]);
  });

  it('운영자가 정한 금액은 태그가 아니라 설명 첫 문장으로 알린다', () => {
    renderConfirm([reason('MANUAL_PRICE_CHANGE')]);
    expect(screen.queryByRole('list')).toBeNull();
    expect(
      screen.getByRole('dialog', { name: '운영자 확인이 필요해요' })
        .textContent,
    ).toContain('운영자가 정한 금액이 있어 바꾼 조건으로 금액을 다시 정해요.');
  });

  it('조건 고치기는 받지 않고 닫는다', () => {
    const { onOpenChange, onConfirm } = renderConfirm();
    fireEvent.click(screen.getByRole('button', { name: '조건 고치기' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('이대로 받기를 누르면 받는다', () => {
    const { onConfirm } = renderConfirm();
    fireEvent.click(screen.getByRole('button', { name: '이대로 받기' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
