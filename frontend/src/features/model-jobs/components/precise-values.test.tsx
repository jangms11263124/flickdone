// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelJobOperation } from '../api/model-jobs-api';
import { HOLE_THROUGH } from '../utils/test-model-job';
import { PreciseValues } from './precise-values';

afterEach(cleanup);

const ops: ModelJobOperation[] = [
  { op: 'RESIZE', axis: 'Z', targetMm: 40, keepProportions: true },
  { ...HOLE_THROUGH },
];

function renderCard(props: Partial<Parameters<typeof PreciseValues>[0]> = {}) {
  const onConfirm = vi.fn();
  render(
    <PreciseValues
      operations={ops}
      interpretationId="int_hole"
      sourceName="bracket_v3.stl"
      onConfirm={onConfirm}
      submitting={false}
      error={null}
      {...props}
    />,
  );
  return { onConfirm };
}

const input = (name: string) =>
  screen.getByRole('spinbutton', { name }) as HTMLInputElement;

describe('PreciseValues', () => {
  it('연산마다 이름 줄과 치수 칸, 바꾸지 않는 값은 글로', () => {
    renderCard();

    expect(
      screen.getByRole('heading', { name: '이렇게 고칠게요' }),
    ).toBeTruthy();
    expect(screen.getByText('원본 · bracket_v3.stl')).toBeTruthy();
    expect(screen.getByRole('group', { name: '크기 · 높이' })).toBeTruthy();
    expect(
      screen.getByRole('group', { name: '구멍 · 윗면 가운데' }),
    ).toBeTruthy();
    expect(input('높이').value).toBe('40');
    expect(input('구멍 지름').value).toBe('5');
    // 끝까지 뚫는 구멍은 깊이 칸이 없다
    expect(screen.queryByRole('spinbutton', { name: '구멍 깊이' })).toBeNull();
    expect(screen.getByText('끝까지')).toBeTruthy();
    expect(screen.getByText('비율 유지')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '이대로 고치기 · 10초' }),
    ).toBeTruthy();
  });

  it('키링 구멍 줄은 칸 없이 자리를 서버가 정한다고만 쓰고, 그대로 다시 보낸다 (S15P31D110-371)', () => {
    const { onConfirm } = renderCard({
      operations: [ops[0]!, { op: 'KEYRING_HOLE' }],
      failure: {
        code: 'OPERATION_FAILED',
        message: '',
        retryable: false,
        details: { operationIndex: 1 },
      },
    });

    const row = screen.getByRole('group', { name: '키링 구멍' });
    expect(row.textContent).toContain('모양에 맞춘 자리');
    expect(row.textContent).toContain('키링 구멍을 낼 자리를 찾지 못했어요');
    expect(screen.getAllByRole('spinbutton')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: /이대로 고치기/ }));
    expect(onConfirm).toHaveBeenCalledWith({
      plan: {
        generative: null,
        operations: [ops[0], { op: 'KEYRING_HOLE' }],
      },
      interpretationId: 'int_hole',
    });
  });

  it('고친 값으로 접수 본문을 만든다 (면 · 끝까지는 그대로)', () => {
    const { onConfirm } = renderCard();

    fireEvent.change(input('구멍 지름'), { target: { value: '4.5' } });
    fireEvent.click(screen.getByRole('button', { name: /이대로 고치기/ }));

    expect(onConfirm).toHaveBeenCalledWith({
      plan: {
        generative: null,
        operations: [
          { op: 'RESIZE', axis: 'Z', targetMm: 40, keepProportions: true },
          { ...HOLE_THROUGH, diameterMm: 4.5 },
        ],
      },
      interpretationId: 'int_hole',
    });
  });

  it('범위를 벗어나면 보내지 않고 오류를 보이며 그 칸으로 간다', () => {
    const { onConfirm } = renderCard();

    fireEvent.change(input('높이'), { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: /이대로 고치기/ }));

    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText('1~210mm로 적어주세요')).toBeTruthy();
    expect(input('높이').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input('높이'));
  });

  it('실패가 가리킨 칸 · 연산에 이유를 보이고, 고치면 지운다', () => {
    renderCard({
      failure: {
        code: 'PLAN_INVALID',
        message: '',
        retryable: false,
        details: {
          fields: [
            {
              path: 'plan.operations.1.diameterMm',
              reason: '면보다 작게 적어주세요',
            },
          ],
          operationIndex: 0,
        },
      },
    });

    expect(screen.getByText('면보다 작게 적어주세요')).toBeTruthy();
    expect(input('구멍 지름').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('이 값으로 넣지 못했어요')).toBeTruthy();

    fireEvent.change(input('구멍 지름'), { target: { value: '4' } });
    fireEvent.change(input('높이'), { target: { value: '35' } });
    expect(screen.queryByText('면보다 작게 적어주세요')).toBeNull();
    expect(screen.queryByText('이 값으로 넣지 못했어요')).toBeNull();
  });

  it('보내는 중 · 접수 실패', () => {
    renderCard({
      submitting: true,
      error: '원본 파일을 쓸 수 없어요. 파일을 다시 올려주세요.',
    });

    expect(input('높이').disabled).toBe(true);
    expect(
      screen
        .getByRole('button', { name: '보내는 중' })
        .getAttribute('aria-busy'),
    ).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe(
      '원본 파일을 쓸 수 없어요. 파일을 다시 올려주세요.',
    );
  });
});
