// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelJob } from '../api/model-jobs-api';
import { modelJob } from '../utils/test-model-job';
import { ModelJobPanel } from './model-job-panel';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderPanel(
  job: ModelJob | null,
  props: Partial<Parameters<typeof ModelJobPanel>[0]> = {},
) {
  const handlers = {
    onReload: vi.fn(),
    onCancel: vi.fn(),
    onRetry: vi.fn(),
  };
  render(
    <ModelJobPanel
      job={job}
      loadError={null}
      canceling={false}
      cancelError={null}
      retrying={false}
      retryError={null}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

const stepStates = () =>
  screen
    .getAllByRole('listitem')
    .map((item) => item.getAttribute('data-state'));

describe('ModelJobPanel', () => {
  it('차례 기다리기: 앞 건수 · 예상 시간 · 6단계 · 순서 안내 · 그만 만들기', () => {
    const { onCancel } = renderPanel(modelJob({ queueAhead: 2 }));

    expect(
      screen.getByRole('heading', { name: '만들 차례를 기다리고 있어요' }),
    ).toBeTruthy();
    expect(screen.getByText('앞에 2건이 있어요')).toBeTruthy();
    expect(
      screen.getByText(/내 차례까지 약 4~6분 · 시작하면 보통 2~3분/),
    ).toBeTruthy();
    expect(stepStates()).toEqual(Array(6).fill('pending'));
    expect(
      screen.getByText(
        /창을 닫거나 다른 모델 조건을 골라도 순서는 그대로예요\./,
      ),
    ).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(
      '만들 차례를 기다리고 있어요. 앞에 2건이 있어요.',
    );

    fireEvent.click(screen.getByRole('button', { name: '그만 만들기' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('button', { name: '시작된 화면 보기' }),
    ).toBeNull();
  });

  it('앞 건수를 모르면 그 줄을 빼고 보통 걸리는 시간만 보인다', () => {
    renderPanel(modelJob());

    expect(screen.queryByText(/앞에/)).toBeNull();
    expect(screen.getByText('시작하면 보통 2~3분 걸려요')).toBeTruthy();
  });

  it('만드는 중: 단계 · 경과 시간 · 그림(있을 때만), 1초마다 시간을 다시 그린다', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date('2026-11-03T05:15:12.000Z'));
    renderPanel(
      modelJob({
        status: 'GPU_RUNNING',
        stage: 'BUILDING_3D',
        startedAt: '2026-11-03T05:14:00.000Z',
      }),
      { conceptImageUrl: 'https://storage.example/concept.png' },
    );

    expect(
      screen.getByRole('heading', { name: '모양을 만들고 있어요' }),
    ).toBeTruthy();
    expect(stepStates()).toEqual([
      'done',
      'done',
      'current',
      'pending',
      'pending',
      'pending',
    ]);
    expect(screen.getByText('1분 12초 지남')).toBeTruthy();
    expect(screen.getByText('보통 2~3분')).toBeTruthy();
    expect(
      screen.getByRole('img', { name: 'AI가 먼저 그린 그림' }),
    ).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(
      '3D 모양 세우기 중이에요.',
    );

    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText('1분 15초 지남')).toBeTruthy();

    // 3분을 넘기면 "조금 더 걸리고 있어요"
    act(() => vi.advanceTimersByTime(110_000));
    expect(screen.getByText('조금 더 걸리고 있어요')).toBeTruthy();
    expect(screen.queryByText('보통 2~3분')).toBeNull();
    expect(
      screen.queryByRole('button', { name: '다 만든 화면 보기' }),
    ).toBeNull();
  });

  it('그림 주소가 없으면 그림 자리를 두지 않는다', () => {
    renderPanel(modelJob({ status: 'CPU_RUNNING', stage: 'MAKING_PRINTABLE' }));

    expect(screen.queryByRole('img')).toBeNull();
  });

  it('그만두는 중 · 그만두지 못함', () => {
    renderPanel(modelJob({ status: 'GPU_RUNNING' }), {
      canceling: true,
      cancelError: '그만두지 못했어요. 다시 시도해주세요.',
    });

    expect(
      screen
        .getByRole('button', { name: '그만두는 중' })
        .getAttribute('aria-busy'),
    ).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe(
      '그만두지 못했어요. 다시 시도해주세요.',
    );
  });

  it('실패: 코드별 문구, 다시 할 수 있으면 다시 만들기(테두리) 하나, 꽉 찬 색 · 글 고치기 없음', () => {
    const { onRetry } = renderPanel(
      modelJob({
        status: 'FAILED',
        failure: {
          code: 'GENERATION_FAILED',
          message: 'x',
          retryable: true,
          details: {},
        },
      }),
    );

    // 목록 없는 카드라 제목 · 할 일 · 버튼을 가운데에 모은다
    expect(
      screen.getByRole('heading', { name: '모양을 만들지 못했어요' })
        .parentElement?.className,
    ).toContain('text-center');
    expect(screen.getByText('다시 만들어주세요.')).toBeTruthy();
    const retry = screen.getByRole('button', { name: '다시 만들기' });
    expect(retry.getAttribute('data-variant')).toBe('secondary');
    expect(screen.queryByRole('button', { name: '글 고치기' })).toBeNull();
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('다시 할 수 없고 수치와 상관없는 실패는 버튼 없이 안내만 둔다', () => {
    renderPanel(
      modelJob({
        status: 'FAILED',
        failure: {
          code: 'OUTPUT_TOO_LARGE',
          message: 'x',
          retryable: false,
          details: {},
        },
      }),
    );

    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(
      screen.getByText('더 단순한 모양으로 다시 적어주세요.'),
    ).toBeTruthy();
  });

  it('다 만들면 결과 자리(children), 그만둔 작업은 아무것도 보이지 않는다', () => {
    renderPanel(modelJob({ status: 'SUCCEEDED' }), {
      children: <p>결과 자리</p>,
    });
    expect(screen.getByText('결과 자리')).toBeTruthy();
    cleanup();

    renderPanel(modelJob({ status: 'CANCELED' }));
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('그만 만들었어요.');
  });

  it('불러오는 중 · 불러오지 못함', () => {
    const { onReload } = renderPanel(null, {
      loadError: '진행 상황을 불러오지 못했어요. 다시 시도해주세요.',
    });

    expect(screen.queryByText('진행 상황을 불러오는 중이에요')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(onReload).toHaveBeenCalledTimes(1);
    cleanup();

    renderPanel(null);
    expect(screen.getByText('진행 상황을 불러오는 중이에요')).toBeTruthy();
  });

  it('실패 까닭이 없어도 안내를 보인다', () => {
    renderPanel(modelJob({ status: 'FAILED', failure: null }));

    expect(
      screen.getByRole('heading', { name: '모양을 만들지 못했어요' }),
    ).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('치수 때문에 실패하면 수치 고치기(테두리) 하나', () => {
    const onEditValues = vi.fn();
    renderPanel(
      modelJob({
        status: 'FAILED',
        failure: {
          code: 'OUT_OF_BUILD_VOLUME',
          message: 'x',
          retryable: false,
          details: {},
        },
      }),
      { onEditValues },
    );

    const values = screen.getByRole('button', { name: '수치 고치기' });
    expect(values.getAttribute('data-variant')).toBe('secondary');
    expect(screen.getByText('크기를 줄여주세요.')).toBeTruthy();
    fireEvent.click(values);
    expect(onEditValues).toHaveBeenCalledTimes(1);
  });

  it('확인 카드에 고칠 값이 없는 작업(편집의 크기 · 구멍)은 수치 고치기 없이 안내만', () => {
    renderPanel(
      modelJob({
        kind: 'SHAPE_EDIT',
        status: 'FAILED',
        failure: {
          code: 'OUT_OF_BUILD_VOLUME',
          message: 'x',
          retryable: false,
          details: {},
        },
      }),
      { onEditValues: vi.fn() },
    );

    expect(screen.getByText('크기를 줄여주세요.')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('수치와 상관없는 실패에는 수치 고치기가 없다', () => {
    renderPanel(
      modelJob({
        status: 'FAILED',
        failure: {
          code: 'SOURCE_UNREADABLE',
          message: 'x',
          retryable: false,
          details: {},
        },
      }),
      { onEditValues: vi.fn() },
    );

    expect(screen.queryByRole('button', { name: '수치 고치기' })).toBeNull();
  });
});
