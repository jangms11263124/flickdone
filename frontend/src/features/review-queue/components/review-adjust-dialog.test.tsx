// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Policy } from '@/features/masters/api/masters-api';
import { samplePolicy } from '@/features/masters/test/sample-policy';
import type { ReviewAdjustInput } from '../types';
import type { ReviewResolveFailure } from '../utils/review-resolve-error';
import { ReviewAdjustDialog } from './review-adjust-dialog';
import { pricedItem, unpricedItem } from './review-queue.fixtures';

const api = vi.hoisted(() => ({ fetchPolicy: vi.fn() }));
vi.mock('@/features/masters/api/masters-api', () => api);

/** 스탠다드 그레이(0.05·0.1, 연마) + 터프(0.1만, 후공정 없음). 기본 후처리는 필수, 도색·플렉시블은 비활성 */
const policy: Policy = {
  ...samplePolicy,
  materials: [
    samplePolicy.materials[0],
    {
      ...samplePolicy.materials[0],
      code: 'TOUGH',
      name: '터프',
      secPerLayer: { '0.10': 9 },
      finishesAllowed: ['BASIC'],
    },
    samplePolicy.materials[1],
  ],
};

const computed = pricedItem({
  options: {
    materialCode: 'STD_GREY',
    layerHeightMm: 0.05,
    quantity: 10,
    finishCodes: ['BASIC', 'POLISH'],
    orientation: 'X_UP',
  },
  requestedFinishText: null,
});
/** 계산하지 못한 품목(품목 2): 옵션·단가·납기·출력 방향을 모두 입력해야 한다 */
const manual = unpricedItem();
const task = {
  quote: { quoteNo: 'Q-1' },
  items: [computed, manual],
  reasons: [{ code: 'ANALYSIS_FAILED', itemNo: 2 }],
};

function setup(
  props: Partial<{
    task: typeof task;
    pending: boolean;
    failure: ReviewResolveFailure | null;
  }> = {},
) {
  const onSubmit = vi.fn<(request: ReviewAdjustInput) => void>();
  const onOpenChange = vi.fn();
  const view = render(
    <ReviewAdjustDialog
      open
      task={props.task ?? task}
      pending={props.pending ?? false}
      failure={props.failure ?? null}
      onOpenChange={onOpenChange}
      onSubmit={onSubmit}
    />,
  );
  return { onSubmit, onOpenChange, ...view };
}

const card = (itemNo: number) =>
  screen.getByRole('listitem', { name: `품목 ${itemNo} 조정` });
const field = (scope: HTMLElement, name: RegExp) =>
  within(scope).getByLabelText(name) as
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const reasonField = () =>
  screen.getByLabelText(/조정 사유/) as HTMLTextAreaElement;
const change = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });
const submit = () =>
  fireEvent.click(screen.getByRole('button', { name: '조정하기' }));

/** 정책이 도착해 입력 화면이 그려질 때까지 기다린다 */
const ready = () => screen.findByRole('list', { name: '조정할 품목' });

beforeEach(() => {
  api.fetchPolicy.mockReset();
  api.fetchPolicy.mockResolvedValue(policy);
});
afterEach(cleanup);

describe('정책 불러오기', () => {
  it('불러오는 동안 안내하고 정책이 오면 품목 입력을 보인다', async () => {
    setup();
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');
    await ready();
    expect(screen.queryByRole('status')).toBeNull();
    expect(card(1)).toBeTruthy();
    expect(card(2)).toBeTruthy();
  });

  it('정책을 불러오지 못하면 다시 불러오기를 보이고 누르면 다시 받는다', async () => {
    api.fetchPolicy.mockRejectedValueOnce(new Error('down'));
    setup();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('정책을 불러오지 못했어요');
    expect(screen.queryByRole('button', { name: '조정하기' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await ready();
    expect(api.fetchPolicy).toHaveBeenCalledTimes(2);
  });
});

describe('선택지와 현재 값', () => {
  it.each([
    { pricingSource: 'ENGINE' as const, items: [] },
    { pricingSource: 'MANUAL' as const, items: [{ itemNo: 1, unitPrice: 13268 }] },
  ])(
    '새 분석 결과가 있으면 $pricingSource 단가와 옵션을 편집하지 않고 조정한다',
    async ({ pricingSource, items }) => {
      const { onSubmit } = setup({
        task: {
          ...task,
          items: [
            {
              ...computed,
              pricingSource,
              adjustmentMode: 'ENGINE',
              analysisUpdateAvailable: true,
            },
          ],
        },
      });
      await ready();
      expect(screen.getByText(/새 분석 결과를 반영할 수 있어요/)).toBeTruthy();
      change(reasonField(), '새 분석 결과 반영');
      submit();

      expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
        items,
        reason: '새 분석 결과 반영',
      });
    },
  );

  it('열린 조정 화면이 최신 분석을 받으면 입력을 유지하고 엔진 계산으로 제출한다', async () => {
    const previousItem = pricedItem({
      ...computed,
      adjustmentMode: 'MANUAL',
    });
    const previous = {
      ...task,
      items: [previousItem],
      reasons: [{ code: 'ANALYSIS_FAILED', itemNo: 1 }],
    };
    const { rerender, onSubmit, onOpenChange } = setup({ task: previous });
    await ready();
    expect(field(card(1), /^단가/).value).toBe('13268');
    expect(field(card(1), /^납기/)).toBeTruthy();
    change(field(card(1), /^수량/), '11');
    change(reasonField(), '재분석으로 다시 계산');

    const showMode = (adjustmentMode: typeof previousItem.adjustmentMode) => {
      rerender(
        <ReviewAdjustDialog
          open
          task={{ ...previous, items: [{ ...previousItem, adjustmentMode }] }}
          pending={false}
          failure={null}
          onOpenChange={onOpenChange}
          onSubmit={onSubmit}
        />,
      );
    };
    showMode('ANALYZING');
    expect(screen.getByText(/품목 1의 분석이 끝나면/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '조정하기' })).toHaveProperty(
      'disabled',
      true,
    );
    showMode('ENGINE');
    expect(within(card(1)).queryByLabelText(/^납기/)).toBeNull();
    expect(within(card(1)).queryByLabelText(/^출력 방향/)).toBeNull();
    expect(field(card(1), /^단가/).value).toBe('');
    expect(field(card(1), /^수량/).value).toBe('11');
    expect(reasonField().value).toBe('재분석으로 다시 계산');

    submit();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      items: [
        {
          itemNo: 1,
          options: {
            materialCode: 'STD_GREY',
            quantity: 11,
            finishCodes: ['POLISH'],
            layerHeightMm: 0.05,
          },
        },
      ],
      reason: '재분석으로 다시 계산',
    });
  });

  it('활성 재질만 고르게 하고 비활성 재질은 목록에 없다', async () => {
    setup();
    await ready();
    const material = field(card(1), /^재질/) as HTMLSelectElement;
    expect([...material.options].map((o) => o.textContent)).toEqual([
      '스탠다드 그레이',
      '터프',
    ]);
    expect(material.value).toBe('STD_GREY');
  });

  it('후공정은 재질이 허용하는 활성·선택 후공정만 보이고 필수 후공정은 기본 포함으로 안내한다', async () => {
    setup();
    await ready();
    const scope = card(1);
    expect(within(scope).getByRole('checkbox', { name: '연마' })).toBeTruthy();
    // 필수(기본 후처리)·비활성(도색)은 고를 수 없다
    expect(
      within(scope).queryByRole('checkbox', { name: /기본 후처리/ }),
    ).toBeNull();
    expect(within(scope).queryByRole('checkbox', { name: /도색/ })).toBeNull();
    expect(scope.textContent).toContain('기본 후처리는 항상 들어가요');
  });

  it('레이어 두께는 재질과 장비가 함께 지원하는 값만 고르게 한다', async () => {
    setup();
    await ready();
    const layer = field(card(1), /^레이어 두께/) as HTMLSelectElement;
    expect([...layer.options].map((o) => o.textContent)).toEqual([
      '기본 두께',
      '0.05mm',
      '0.1mm',
    ]);
    change(field(card(1), /^재질/), 'TOUGH');
    const after = field(card(1), /^레이어 두께/) as HTMLSelectElement;
    expect([...after.options].map((o) => o.textContent)).toEqual([
      '기본 두께',
      '0.1mm',
    ]);
  });

  it('칸마다 현재 값을 보이고 바꾸면 변경됨으로 구분하며 원래대로 되돌린다', async () => {
    setup();
    await ready();
    const scope = card(1);
    expect(scope.textContent).toContain('현재: 스탠다드 그레이');
    expect(scope.textContent).toContain('현재: 10개');
    expect(within(scope).queryByText('변경됨')).toBeNull();
    const reset = within(scope).getByRole('button', {
      name: '원래대로',
    }) as HTMLButtonElement;
    expect(reset.disabled).toBe(true);

    change(field(scope, /^수량/), '20');
    expect(within(scope).getAllByText('변경됨').length).toBeGreaterThan(0);
    expect(reset.disabled).toBe(false);
    // 현재 값은 바꿔도 그대로다
    expect(scope.textContent).toContain('현재: 10개');
    fireEvent.click(reset);
    expect((field(scope, /^수량/) as HTMLInputElement).value).toBe('10');
    expect(within(scope).queryByText('변경됨')).toBeNull();
  });

  it('재질을 바꾸면 새 재질에서 쓸 수 없는 후공정과 두께를 비운다', async () => {
    setup();
    await ready();
    const scope = card(1);
    expect(
      (
        within(scope).getByRole('checkbox', {
          name: '연마',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    change(field(scope, /^재질/), 'TOUGH');
    expect(within(scope).queryByRole('checkbox', { name: '연마' })).toBeNull();
    expect((field(scope, /^레이어 두께/) as HTMLSelectElement).value).toBe('');
  });

  it('계산하지 못한 품목만 납기·출력 방향을 입력받고 필수임을 알린다', async () => {
    setup();
    await ready();
    expect(within(card(1)).queryByLabelText(/납기/)).toBeNull();
    expect(within(card(1)).queryByLabelText(/출력 방향/)).toBeNull();
    expect(field(card(2), /납기/)).toBeTruthy();
    expect(field(card(2), /출력 방향/)).toBeTruthy();
    expect(card(2).textContent).toContain('직접 입력 필요');
    expect(card(2).textContent).toContain('고객이 적은 요청');
    expect(card(2).textContent).toContain('내열 소재');
  });
});

describe('제출', () => {
  it('조정 사유가 비어 있으면 보내지 않고 오류를 보이며 포커스를 옮긴다', async () => {
    const { onSubmit } = setup();
    await ready();
    change(field(card(1), /^수량/), '20');
    // 품목 2는 필수 입력이 비어 있어 먼저 걸리지만, 사유 오류도 함께 보인다
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(await screen.findByText('조정 사유를 입력해주세요.')).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true'),
    );
  });

  it('바꾼 게 없으면 변경한 내용이 없다고 알린다', async () => {
    const { onSubmit } = setup({ task: { ...task, items: [computed] } });
    await ready();
    change(reasonField(), '사유');
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      (await screen.findByText(/변경한 내용이 없어요/)).textContent,
    ).toBeTruthy();
  });

  it('계산하지 못한 품목의 필수 칸이 비어 있으면 칸마다 오류를 보인다', async () => {
    const { onSubmit } = setup();
    await ready();
    change(reasonField(), '사유');
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    const scope = card(2);
    expect(await within(scope).findByText('재질을 골라주세요.')).toBeTruthy();
    expect(within(scope).getByText(/수량: 값을 입력/)).toBeTruthy();
    expect(within(scope).getByText(/단가: 값을 입력/)).toBeTruthy();
    expect(
      within(scope).getByText(/납기 \(영업일\): 값을 입력|납기.*입력/),
    ).toBeTruthy();
    expect(within(scope).getByText('출력 방향을 골라주세요.')).toBeTruthy();
  });

  it('오류를 고치면 바로 사라진다', async () => {
    setup({ task: { ...task, items: [computed] } });
    await ready();
    change(reasonField(), '사유');
    change(field(card(1), /^수량/), '0');
    submit();
    expect(await screen.findByText(/수량: 1~10,000/)).toBeTruthy();
    change(field(card(1), /^수량/), '5');
    expect(screen.queryByText(/수량: 1~10,000/)).toBeNull();
  });

  it('올바르면 바꾼 품목만 담은 요청으로 제출한다', async () => {
    const { onSubmit } = setup({ task: { ...task, items: [computed] } });
    await ready();
    change(field(card(1), /^수량/), ' 20 ');
    change(field(card(1), /^단가/), '15000');
    change(reasonField(), '  수량·단가를 맞췄어요  ');
    change(screen.getByLabelText(/운영자 메모/), '내부 확인');
    submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      items: [
        {
          itemNo: 1,
          options: {
            materialCode: 'STD_GREY',
            quantity: 20,
            finishCodes: ['POLISH'],
            layerHeightMm: 0.05,
          },
          unitPrice: 15000,
        },
      ],
      reason: '수량·단가를 맞췄어요',
      note: '내부 확인',
    });
  });

  it('계산하지 못한 품목은 옵션·단가·납기·출력 방향을 채우면 모두 담아 제출한다', async () => {
    const { onSubmit } = setup({ task: { ...task, items: [manual] } });
    await ready();
    const scope = card(2);
    change(field(scope, /^재질/), 'TOUGH');
    change(field(scope, /^수량/), '3');
    change(field(scope, /^단가/), '9000');
    change(field(scope, /납기/), '7');
    change(field(scope, /출력 방향/), 'Y_UP');
    change(reasonField(), '직접 계산했어요');
    submit();
    expect(onSubmit).toHaveBeenCalledWith({
      items: [
        {
          itemNo: 2,
          options: {
            materialCode: 'TOUGH',
            quantity: 3,
            finishCodes: [],
            layerHeightMm: null,
          },
          unitPrice: 9000,
          leadTimeBusinessDays: 7,
          orientation: 'Y_UP',
        },
      ],
      reason: '직접 계산했어요',
    });
  });
});

describe('요청 중과 서버 거절', () => {
  it('요청 중에는 입력과 버튼이 잠기고 대화상자가 닫히지 않는다', async () => {
    const { onOpenChange } = setup({ pending: true });
    await ready();
    expect((field(card(1), /^수량/) as HTMLInputElement).disabled).toBe(true);
    expect(
      (screen.getByRole('button', { name: '조정하는 중' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: '취소' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('서버가 품목을 거절하면 그 품목에 표시하고 안내를 보이며 입력은 그대로 둔다', async () => {
    const failure: ReviewResolveFailure = {
      message: '품목 1의 입력을 서버가 받아들이지 않았어요.',
      alreadyResolved: false,
      outdated: false,
      itemNos: [1],
    };
    const view = setup({
      task: { ...task, items: [computed, { ...computed, itemNo: 3 }] },
    });
    await ready();
    change(field(card(1), /^수량/), '20');
    view.rerender(
      <ReviewAdjustDialog
        open
        task={{ ...task, items: [computed, { ...computed, itemNo: 3 }] }}
        pending={false}
        failure={failure}
        onOpenChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(within(card(1)).getByRole('alert').textContent).toContain(
      '서버가 이 품목을 받아들이지 않았어요',
    );
    expect(within(card(3)).queryByRole('alert')).toBeNull();
    expect(screen.getByText(failure.message)).toBeTruthy();
    expect((field(card(1), /^수량/) as HTMLInputElement).value).toBe('20');
  });

  it('정책 때문에 거절되면 최신 정책을 다시 받고 입력은 지킨다', async () => {
    const view = setup({ task: { ...task, items: [computed] } });
    await ready();
    change(field(card(1), /^수량/), '20');
    expect(api.fetchPolicy).toHaveBeenCalledTimes(1);
    const updated: Policy = {
      ...policy,
      materials: policy.materials.filter((m) => m.code !== 'TOUGH'),
    };
    api.fetchPolicy.mockResolvedValue(updated);
    view.rerender(
      <ReviewAdjustDialog
        open
        task={{ ...task, items: [computed] }}
        pending={false}
        failure={{
          message: '정책이 바뀌었어요.',
          alreadyResolved: false,
          outdated: false,
          policyStale: true,
          itemNos: [1],
        }}
        onOpenChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    await waitFor(() => expect(api.fetchPolicy).toHaveBeenCalledTimes(2));
    await act(async () => {});
    // 입력 화면과 입력값은 그대로이고, 새 정책의 선택지가 반영된다
    expect((field(card(1), /^수량/) as HTMLInputElement).value).toBe('20');
    const material = field(card(1), /^재질/) as HTMLSelectElement;
    expect([...material.options].map((o) => o.textContent)).toEqual([
      '스탠다드 그레이',
    ]);
  });

  it('최신 정책을 받지 못해도 이전 정책으로 입력을 이어갈 수 있다', async () => {
    const view = setup({ task: { ...task, items: [computed] } });
    await ready();
    api.fetchPolicy.mockRejectedValue(new Error('down'));
    view.rerender(
      <ReviewAdjustDialog
        open
        task={{ ...task, items: [computed] }}
        pending={false}
        failure={{
          message: '정책이 바뀌었어요.',
          alreadyResolved: false,
          outdated: false,
          policyStale: true,
        }}
        onOpenChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(
      (await screen.findAllByText(/최신 정책을 확인하지 못했어요/)).length,
    ).toBeGreaterThan(0);
    expect(card(1)).toBeTruthy();
  });
});
