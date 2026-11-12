// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelVersion } from '../utils/model-versions';
import {
  jobResult,
  succeededHoleJob,
  succeededJob,
} from '../utils/test-model-job';
import { EditResultCard } from './edit-result-card';
import { ExampleChips } from '@/components/chat/example-chips';
import {
  MODEL_EXAMPLES_LABEL,
  uploadedExamples,
} from '../utils/model-examples';

afterEach(cleanup);

const hole: ModelVersion = {
  job: succeededHoleJob(),
  text: '윗면 가운데에 지름 5mm 구멍 끝까지 뚫어 줘',
  base: null,
};
const resize: ModelVersion = {
  job: succeededHoleJob(
    {
      jobId: 'mjb_2',
      plan: {
        generative: null,
        operations: [
          { op: 'RESIZE', axis: 'Z', targetMm: 40, keepProportions: true },
          { op: 'KEYRING_LOOP' },
        ],
      },
    },
    jobResult({
      warnings: [
        {
          code: 'THICKENED',
          message: '0.6mm보다 얇은 부분을 출력할 수 있게 두껍게 만들었어요.',
        },
      ],
    }),
  ),
  base: 0,
};

function renderCard(props: Partial<Parameters<typeof EditResultCard>[0]> = {}) {
  const handlers = { onSelect: vi.fn(), onUse: vi.fn() };
  render(
    <EditResultCard
      versions={[hole]}
      index={0}
      selected={1}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

const badges = () =>
  [...document.querySelectorAll('[data-slot="badge"]')].map(
    (badge) => badge.textContent,
  );

describe('EditResultCard', () => {
  it('정밀 편집: 한 일 제목 · 걸린 시간 · 면 · 위치 · 지름 · 끝까지 · ±0.1mm', () => {
    renderCard({ onUse: undefined });

    expect(
      screen.getByRole('heading', { name: '윗면 가운데에 구멍을 뚫었어요' }),
    ).toBeTruthy();
    expect(screen.getByText('8초')).toBeTruthy();
    expect(badges()).toEqual([
      '윗면',
      '가운데',
      '지름 5.0mm',
      '끝까지',
      '오차 ±0.1mm',
    ]);
    // 쓰면 다시 분석하므로 판정 · 확인하지 못함은 되풀이하지 않는다
    expect(screen.queryByText('출력할 수 있는 모양이에요')).toBeNull();
    expect(
      screen.queryByText('일부 항목은 견적 단계에서 다시 확인해요'),
    ).toBeNull();
    expect(
      screen.getByText(
        '원본 파일은 그대로 있어요. 수정 1을 쓰면 다시 분석해서 금액을 계산해요.',
      ),
    ).toBeTruthy();
  });

  it('품목 파일 바꾸기가 없으면 견적에 쓰기는 준비 중, 원본 그대로는 원본을 고른다', () => {
    const { onSelect } = renderCard({ onUse: undefined });

    const use = screen.getByRole('button', {
      name: '견적에 수정 1 쓰기 · 준비 중',
    }) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    // 주 버튼은 줄 오른쪽 끝 (docs/ui-rules.md 2.5)
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual([
      '원본 그대로',
      '견적에 수정 1 쓰기 · 준비 중',
    ]);

    fireEvent.click(screen.getByRole('button', { name: '원본 그대로' }));
    expect(onSelect).toHaveBeenCalledWith(0);
  });

  it('견적에 쓰기: 이 수정의 작업으로 부르고, 쓰는 중이면 원본 그대로를 잠근다', () => {
    const { onUse } = renderCard();
    fireEvent.click(screen.getByRole('button', { name: '견적에 수정 1 쓰기' }));
    expect(onUse).toHaveBeenCalledWith('mjb_1');
    cleanup();

    renderCard({
      using: true,
      useError: '견적에 쓰지 못했어요. 다시 시도해주세요.',
    });
    expect(
      (screen.getByRole('button', { name: '원본 그대로' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(
      '견적에 쓰지 못했어요. 다시 시도해주세요.',
    );
  });

  it('원본을 보고 있으면 견적에는 원본, 버튼은 수정 N로 하나', () => {
    const { onSelect } = renderCard({ selected: 0 });

    expect(screen.getByText('견적에는 원본을 그대로 써요.')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '수정 1로' }));
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it('견적에 쓴 수정이면 버튼 없이 썼다고만 알린다', () => {
    renderCard({ applied: true });

    expect(screen.getByText('견적에 수정 1을 썼어요.')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('앞 카드는 기록만, 마지막 카드에 여러 연산 · 자동으로 고친 점', () => {
    renderCard({ versions: [hole, resize], index: 0, selected: 2 });
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByText(/원본 파일은 그대로 있어요/)).toBeNull();
    cleanup();

    renderCard({ versions: [hole, resize], index: 1, selected: 2 });
    expect(
      screen.getByRole('heading', {
        name: '크기를 맞추고 키링 고리를 달았어요',
      }),
    ).toBeTruthy();
    expect(badges()).toEqual([
      '높이 40.0mm',
      '비율 유지',
      '윗면',
      '고리 구멍 4.0mm',
      '두께 2.0mm',
      '오차 ±0.1mm',
    ]);
    expect(
      screen.getByText(
        '0.6mm보다 얇은 부분을 출력할 수 있게 두껍게 만들었어요.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        '받침이 필요한 면이 36%예요 · 후처리 비용이 조금 올라가요',
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '견적에 수정 2 쓰기' }),
    ).toBeTruthy();
  });

  it('키링 구멍: 한 일 제목 · 자리 배지, 오차는 붙이지 않고 서버 안내 줄로 자리를 알린다 (S15P31D110-371)', () => {
    const keyringHole: ModelVersion = {
      job: succeededHoleJob(
        {
          jobId: 'mjb_3',
          plan: { generative: null, operations: [{ op: 'KEYRING_HOLE' }] },
        },
        jobResult({
          dfmPreview: { verdict: 'PASS', unmeasured: [], checks: [] },
          warnings: [
            {
              code: 'KEYRING_HOLE',
              message:
                '윗부분에 키링 아이핀 구멍(지름 1.2mm)을 뚫었어요. 출력한 뒤 아이핀을 붙여 드려요.',
            },
          ],
        }),
      ),
      text: '키링 구멍 뚫어 줘',
      base: null,
    };
    renderCard({ versions: [keyringHole] });

    expect(
      screen.getByRole('heading', { name: '키링 구멍을 뚫었어요' }),
    ).toBeTruthy();
    expect(badges()).toEqual(['모양에 맞춘 자리']);
    expect(
      screen.getByText(
        '윗부분에 키링 아이핀 구멍(지름 1.2mm)을 뚫었어요. 출력한 뒤 아이핀을 붙여 드려요.',
      ),
    ).toBeTruthy();
    cleanup();

    // 크기와 함께 고치면 오차는 크기 배지 줄에만 붙는다
    renderCard({
      versions: [
        {
          ...keyringHole,
          job: succeededHoleJob({
            plan: {
              generative: null,
              operations: [
                { op: 'RESIZE', axis: 'Z', targetMm: 40 },
                { op: 'KEYRING_HOLE' },
              ],
            },
          }),
        },
      ],
    });
    expect(
      screen.getByRole('heading', {
        name: '크기를 맞추고 키링 구멍을 뚫었어요',
      }),
    ).toBeTruthy();
    expect(badges()).toEqual([
      '높이 40.0mm',
      '비율 유지',
      '오차 ±0.1mm',
      '모양에 맞춘 자리',
    ]);
  });

  it('형태 편집 결과는 수정 N을 만들었어요', () => {
    renderCard({
      versions: [
        {
          job: succeededJob({ kind: 'SHAPE_EDIT', sourceFileId: 'fil_1' }),
          base: null,
        },
      ],
    });

    expect(
      screen.getByRole('heading', { name: '수정 1을 만들었어요' }),
    ).toBeTruthy();
    expect(badges()).toEqual([]);
  });
});

describe('uploadedExamples', () => {
  it('크기 바꾸기 · 키링 구멍 뚫기 · 모양 바꾸기 · 시험, 키링(예전 고리 · 구멍)이 있으면 키링 칩 없음', () => {
    const onPick = vi.fn();
    render(
      <ExampleChips
        label={MODEL_EXAMPLES_LABEL}
        examples={uploadedExamples(null)}
        onPick={onPick}
      />,
    );

    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      '크기 바꾸기',
      '키링 구멍 뚫기',
      '모양 바꾸기 · 시험',
    ]);
    fireEvent.click(screen.getByRole('button', { name: '키링 구멍 뚫기' }));
    expect(onPick).toHaveBeenCalledWith('키링 구멍을 뚫어줘');
    fireEvent.click(screen.getByRole('button', { name: /모양 바꾸기/ }));
    expect(onPick).toHaveBeenCalledWith('모서리를 둥글게 다듬어줘');
    expect(uploadedExamples('LOOP').map((e) => e.label)).toEqual([
      '크기 바꾸기',
      '모양 바꾸기',
    ]);
    expect(uploadedExamples('HOLE').map((e) => e.label)).toEqual([
      '크기 바꾸기',
      '모양 바꾸기',
    ]);
  });
});
