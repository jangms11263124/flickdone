// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelVersion } from '../utils/model-versions';
import {
  interpretation,
  jobResult,
  keyringHoleJob,
  succeededJob,
} from '../utils/test-model-job';
import { GenResultCard } from './gen-result-card';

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
              '윗부분에 키링 아이핀을 붙일 수 있는 구멍(지름 1.2mm)을 뚫었어요.',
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
        '윗부분에 키링 아이핀을 붙일 수 있는 구멍(지름 1.2mm)을 뚫었어요.',
      ),
    ).toBeTruthy();
  });

  it('해석이 있으면 카드마다 그 모양을 만든 AI 확인 문장을 남기고, 값을 고쳐 만들었으면 고친 값으로 쓴다 (4차 QA 18번)', () => {
    const asked: ModelVersion = { ...first, interpretation: interpretation() };
    const edited: ModelVersion = {
      ...edit,
      interpretation: interpretation({
        interpretationId: 'int_2',
        kind: 'SHAPE_EDIT',
        summaryKo: '꼬리를 위로 말아 올려요.',
      }),
    };
    renderCard({ versions: [asked, edited], index: 0, selected: 1 });
    expect(
      screen.getByText(/앉아 있는 아기 고양이 피규어를 새로 만들고/),
    ).toBeTruthy();
    // 요약 줄은 AI 문장으로 바뀌어 같은 내용을 두 번 쓰지 않는다
    expect(screen.queryByText(/· 가장 긴 변 40mm ·/)).toBeNull();
    cleanup();

    renderCard({ versions: [asked, edited], index: 1, selected: 1 });
    expect(screen.getByText('꼬리를 위로 말아 올려요.')).toBeTruthy();
    cleanup();

    // 크기를 60mm로 고쳐 만들었으면 AI 문장(40mm) 대신 고친 값으로 쓴다
    const resized: ModelVersion = {
      ...asked,
      job: succeededJob({ output: { maxDimensionMm: 60, minWallMm: 0.6 } }),
    };
    renderCard({ versions: [resized] });
    expect(screen.queryByText(/가장 긴 변을 40mm로/)).toBeNull();
    expect(screen.getByText('60mm')).toBeTruthy();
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
