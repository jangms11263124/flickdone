// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelVersion } from '../utils/model-versions';
import {
  jobResult,
  keyringHoleJob,
  succeededJob,
} from '../utils/test-model-job';
import { GenResultCard } from './gen-result-card';
import { ExampleChips } from '@/components/chat/example-chips';
import { MODEL_EXAMPLES_LABEL, modelExamples } from '../utils/model-examples';

afterEach(cleanup);

const first: ModelVersion = { job: succeededJob(), base: null };
const edit: ModelVersion = {
  job: succeededJob(
    {
      jobId: 'mjb_2',
      kind: 'SHAPE_EDIT',
      startedAt: '2026-11-03T05:20:00.000Z',
      finishedAt: '2026-11-03T05:22:31.000Z',
    },
    jobResult({
      dfmPreview: { verdict: 'PASS', unmeasured: [], checks: [] },
      warnings: [],
    }),
  ),
  text: '꼬리를 위로 말아 올려 줘',
  base: 0,
};

function renderCard(props: Partial<Parameters<typeof GenResultCard>[0]> = {}) {
  const handlers = { onSelect: vi.fn(), onProceed: vi.fn() };
  render(
    <GenResultCard
      versions={[first]}
      index={0}
      selected={0}
      subjectKo="아기 고양이 피규어"
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe('GenResultCard', () => {
  it('처음 모양: 제목 · 걸린 시간 · 만든 내용 · 확인 줄 · 진행 버튼', () => {
    const { onProceed } = renderCard();

    expect(
      screen.getByRole('heading', { name: '처음 모양을 만들었어요' }),
    ).toBeTruthy();
    expect(screen.getByText('2분 8초')).toBeTruthy();
    expect(
      screen.getByText(
        '아기 고양이 피규어 · 가장 긴 변 40mm · 키링 고리(구멍 4mm)',
      ),
    ).toBeTruthy();
    expect(screen.getByText('출력할 수 있는 모양이에요')).toBeTruthy();
    expect(
      screen.getByText(
        '받침이 필요한 면이 36%예요 · 후처리 비용이 조금 올라가요',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('일부 항목은 견적 단계에서 다시 확인해요'),
    ).toBeTruthy();
    // 모양이 하나면 되돌아갈 곳이 없다
    expect(screen.queryByRole('button', { name: '처음 모양으로' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '이 모양으로 진행' }));
    expect(onProceed).toHaveBeenCalledWith('mjb_1');
  });

  it('키링 구멍: 만든 내용은 "키링 구멍", 자리는 서버 안내 줄로 알린다 (S15P31D110-371)', () => {
    const job = succeededJob(
      { plan: keyringHoleJob().plan },
      jobResult({
        warnings: [
          {
            code: 'KEYRING_HOLE',
            message:
              '윗부분에 키링 아이핀 구멍(지름 1.2mm)을 뚫었어요. 출력한 뒤 아이핀을 붙여 드려요.',
          },
        ],
      }),
    );
    renderCard({ versions: [{ job, base: null }] });

    expect(
      screen.getByText('아기 고양이 피규어 · 가장 긴 변 40mm · 키링 구멍'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        '윗부분에 키링 아이핀 구멍(지름 1.2mm)을 뚫었어요. 출력한 뒤 아이핀을 붙여 드려요.',
      ),
    ).toBeTruthy();
  });

  it('앞 카드는 제목 · 시간 · 만든 내용만, 확인 줄과 버튼은 마지막 카드에', () => {
    renderCard({ versions: [first, edit], index: 0, selected: 1 });
    expect(
      screen.getByRole('heading', { name: '처음 모양을 만들었어요' }),
    ).toBeTruthy();
    expect(screen.queryByText('출력할 수 있는 모양이에요')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('처음 모양으로: 고르면 버튼이 고른 모양 이름을 따르고 확인 줄도 그 모양 것', () => {
    const { onSelect, onProceed } = renderCard({
      versions: [first, edit],
      index: 1,
      selected: 1,
    });
    expect(
      screen.getByRole('heading', { name: '수정 1을 만들었어요' }),
    ).toBeTruthy();
    expect(screen.getByText('2분 31초')).toBeTruthy();
    expect(screen.queryByText(/받침이 필요한 면/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '처음 모양으로' }));
    expect(onSelect).toHaveBeenCalledWith(0);

    cleanup();
    renderCard({
      versions: [first, edit],
      index: 1,
      selected: 0,
      onProceed,
      onSelect,
    });
    expect(screen.getByText('처음 모양')).toBeTruthy();
    expect(screen.getByText(/받침이 필요한 면이 36%예요/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '처음 모양으로 진행' }));
    expect(onProceed).toHaveBeenCalledWith('mjb_1');
    fireEvent.click(screen.getByRole('button', { name: '수정 1로' }));
    expect(onSelect).toHaveBeenLastCalledWith(1);
  });

  it('결과 등록 API가 없으면 준비 중으로 누를 수 없다', () => {
    renderCard({ onProceed: undefined });
    const button = screen.getByRole('button', {
      name: '이 모양으로 진행 · 준비 중',
    });
    expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('넣는 중 · 실패 문구 · 다른 모양을 만드는 중이면 잠근다', () => {
    renderCard({
      versions: [first, edit],
      index: 1,
      selected: 1,
      proceeding: true,
      proceedError: '이미 견적을 받은 요청이에요.',
    });
    expect(screen.getByRole('alert').textContent).toBe(
      '이미 견적을 받은 요청이에요.',
    );
    expect(
      screen
        .getByRole('button', { name: /견적에 넣는 중/ })
        .getAttribute('aria-busy'),
    ).toBe('true');
    expect(
      screen
        .getByRole('button', { name: '처음 모양으로' })
        .hasAttribute('disabled'),
    ).toBe(true);

    cleanup();
    renderCard({ locked: true });
    expect(
      screen
        .getByRole('button', { name: '이 모양으로 진행' })
        .hasAttribute('disabled'),
    ).toBe(true);
  });
});

describe('modelExamples', () => {
  it('누르면 예시 글을 넘기고, 키링이 없으면 키링 구멍 뚫기를 권한다', () => {
    const onPick = vi.fn();
    render(
      <ExampleChips
        label={MODEL_EXAMPLES_LABEL}
        examples={modelExamples(null)}
        onPick={onPick}
      />,
    );
    expect(screen.getByRole('group', { name: '이런 것도' })).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      '크기 바꾸기',
      '구멍 뚫기',
      '키링 구멍 뚫기',
    ]);
    fireEvent.click(screen.getByRole('button', { name: '키링 구멍 뚫기' }));
    expect(onPick).toHaveBeenCalledWith('키링 구멍을 뚫어줘');
  });

  it('키링이 있는 모양은 키링 칩을 두지 않는다: 구멍은 바꿀 치수가 없고 고리 크기는 r5가 구멍으로 읽는다', () => {
    expect(modelExamples('LOOP').map((e) => e.label)).toEqual([
      '크기 바꾸기',
      '구멍 뚫기',
    ]);
    expect(modelExamples('HOLE').map((e) => e.label)).toEqual([
      '크기 바꾸기',
      '구멍 뚫기',
    ]);
  });
});
