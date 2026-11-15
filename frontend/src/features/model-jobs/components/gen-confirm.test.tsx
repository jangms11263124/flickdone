// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelInterpretation } from '../api/contract';
import {
  interpretation,
  keyringHoleInterpretation,
} from '../utils/test-model-job';
import { GenConfirm, GenConfirmStage } from './gen-confirm';

afterEach(cleanup);

function renderConfirm(
  interp: ModelInterpretation = interpretation(),
  props: Partial<Parameters<typeof GenConfirm>[0]> = {},
) {
  const onConfirm = vi.fn();
  render(
    <GenConfirm
      interpretation={interp}
      onConfirm={onConfirm}
      submitting={false}
      error={null}
      {...props}
    />,
  );
  return { onConfirm };
}

const sizeInput = () =>
  screen.getByRole<HTMLInputElement>('spinbutton', { name: '가장 긴 변' });
/** 크기는 라디오(크기 프리셋 · 직접 입력), 키링 고리 '달기' · 키링 구멍 '뚫기'는 누름 버튼 */
const pressed = (name: string) => {
  const radio = screen.queryByRole<HTMLInputElement>('radio', { name });
  if (radio) return String(radio.checked);
  return screen.getByRole('button', { name }).getAttribute('aria-pressed');
};
/** 굵은 글씨로 나뉜 요약 문단을 글 전체로 찾는다 */
const summary = (text: string) =>
  screen.getByText(
    (_, element) => element?.tagName === 'P' && element.textContent === text,
  );

describe('GenConfirm', () => {
  it('AI가 읽은 문장 · 크기 · 키링 고리 · 세부 치수 안내를 보이고, 이대로 만들기로 접수한다', () => {
    const { onConfirm } = renderConfirm();

    expect(
      screen.getByRole('heading', { name: '이렇게 만들게요' }),
    ).toBeTruthy();
    expect(
      screen.getByText(/앉아 있는 아기 고양이 피규어를 새로 만들고/),
    ).toBeTruthy();
    expect(pressed('직접 입력')).toBe('true');
    expect(sizeInput().value).toBe('40');
    for (const name of ['50mm', '70mm', '100mm', '직접 입력']) {
      expect(screen.getByRole('radio', { name })).toBeTruthy();
    }
    expect(
      screen.getByRole<HTMLInputElement>('spinbutton', {
        name: '고리 구멍 지름',
      }).value,
    ).toBe('4');
    expect(
      screen.getByText(/전체 크기와 고리 구멍은 정확히 맞춰요\./),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '이대로 만들기' }));

    expect(onConfirm).toHaveBeenCalledWith({
      plan: {
        generative: interpretation().plan!.generative,
        operations: [
          { op: 'KEYRING_LOOP', holeDiameterMm: 4, bandThicknessMm: 2 },
        ],
      },
      output: { maxDimensionMm: 40 },
      interpretationId: 'int_1',
    });
  });

  it('크기를 고르면 문장을 고친 값으로 다시 쓰고 값을 굵게 한다', () => {
    const { onConfirm } = renderConfirm();

    fireEvent.click(screen.getByRole('radio', { name: '70mm' }));

    expect(pressed('70mm')).toBe('true');
    const line = summary(
      '아기 고양이 피규어 · 가장 긴 변 70mm · 키링 고리(구멍 4mm)로 만들어요.',
    );
    expect(
      [...line.querySelectorAll('strong')].map((el) => el.textContent),
    ).toEqual(['아기 고양이 피규어', '70mm', '키링 고리']);
    fireEvent.click(screen.getByRole('button', { name: /이대로 만들기/ }));
    expect(onConfirm.mock.calls[0]?.[0].output).toEqual({
      maxDimensionMm: 70,
    });
  });

  it('직접 입력: 칸이 나타나 그리로 가고, 범위를 벗어나면 보내지 않고 오류를 보인다', () => {
    const { onConfirm } = renderConfirm();
    fireEvent.click(screen.getByRole('radio', { name: '50mm' }));
    fireEvent.click(screen.getByRole('radio', { name: '직접 입력' }));
    expect(pressed('직접 입력')).toBe('true');
    expect(pressed('50mm')).toBe('false');
    expect(document.activeElement).toBe(sizeInput());
    fireEvent.change(sizeInput(), { target: { value: '300' } });
    fireEvent.blur(sizeInput());

    fireEvent.click(screen.getByRole('button', { name: /이대로 만들기/ }));

    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText('5~200mm로 적어주세요')).toBeTruthy();
    expect(sizeInput().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(sizeInput());
  });

  it('칸을 떠날 때도 오류를 보인다', () => {
    renderConfirm();
    const hole = screen.getByRole('spinbutton', { name: '고리 구멍 지름' });
    fireEvent.change(hole, { target: { value: '12' } });
    expect(screen.queryByText('2~10mm로 적어주세요')).toBeNull();

    fireEvent.blur(hole);

    expect(screen.getByText('2~10mm로 적어주세요').id).toBe(
      hole.getAttribute('aria-describedby'),
    );
  });

  it('고리 달기를 끄면 고리 칸을 숨기고 고리 없이 보낸다', () => {
    const { onConfirm } = renderConfirm();

    fireEvent.click(screen.getByRole('button', { name: '달기' }));

    expect(
      screen.queryByRole('spinbutton', { name: '고리 구멍 지름' }),
    ).toBeNull();
    expect(screen.getByText(/전체 크기는 정확히 맞춰요\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /이대로 만들기/ }));
    expect(onConfirm.mock.calls[0]?.[0].plan.operations).toEqual([]);
  });

  it('고리만 다는 정밀 편집에서 달기를 끄면 보내지 않고 할 일을 보인다', () => {
    const { onConfirm } = renderConfirm(
      interpretation({
        kind: 'PRECISE_EDIT',
        plan: {
          generative: null,
          operations: [
            { op: 'KEYRING_LOOP', holeDiameterMm: 4, bandThicknessMm: 2 },
          ],
        },
      }),
    );
    const make = () => screen.getByRole('button', { name: /이대로 만들기/ });
    expect(make().hasAttribute('disabled')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '달기' }));

    // 보낼 연산이 없으면 서버가 400을 돌려주므로 버튼을 끄고 할 일을 붙인다
    expect(make().hasAttribute('disabled')).toBe(true);
    // 꺼진 까닭을 화면 읽기 프로그램도 읽게 버튼 설명이 안내 문장을 가리킨다
    const describedBy = make().getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe(
      '고리를 달거나 바꿀 점을 입력창에 적어주세요.',
    );
    fireEvent.click(make());
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '달기' }));
    expect(make().hasAttribute('disabled')).toBe(false);
    expect(
      screen.queryByText('고리를 달거나 바꿀 점을 입력창에 적어주세요.'),
    ).toBeNull();
  });

  it('해석에 고리가 없으면 고리 줄이 없고, 다른 안내는 그대로 보인다', () => {
    renderConfirm(
      interpretation({
        plan: { generative: interpretation().plan!.generative, operations: [] },
        warnings: [{ code: 'SCALED', message: '크기를 줄였어요.' }],
      }),
    );

    expect(screen.queryByRole('button', { name: '달기' })).toBeNull();
    expect(screen.getByText('크기를 줄였어요.')).toBeTruthy();
  });

  it('접수 중 · 접수 실패, 글 고치기 버튼은 없다(입력창으로 고친다)', () => {
    renderConfirm(undefined, {
      submitting: true,
      error: '잠시 후 다시 만들어주세요.',
    });

    expect(
      screen
        .getByRole('button', { name: '보내는 중' })
        .getAttribute('aria-busy'),
    ).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe(
      '잠시 후 다시 만들어주세요.',
    );
    expect(screen.queryByRole('button', { name: '글 고치기' })).toBeNull();
  });

  it('범위를 벗어난 값은 다시 쓴 문장에 넣지 않는다', () => {
    renderConfirm();
    fireEvent.click(screen.getByRole('radio', { name: '직접 입력' }));

    fireEvent.change(sizeInput(), { target: { value: '300' } });

    expect(
      summary('아기 고양이 피규어 · 키링 고리(구멍 4mm)로 만들어요.'),
    ).toBeTruthy();
  });

  it('해석 크기가 칩에 없으면 직접 입력으로 열고, 칩을 고르면 칸을 닫는다', () => {
    const { onConfirm } = renderConfirm(
      interpretation({
        plan: {
          generative: interpretation().plan!.generative,
          operations: [{ op: 'RESIZE', axis: 'LONGEST', targetMm: 45 }],
        },
      }),
    );
    expect(pressed('직접 입력')).toBe('true');
    expect(sizeInput().value).toBe('45');

    fireEvent.click(screen.getByRole('radio', { name: '50mm' }));

    expect(screen.queryByRole('spinbutton', { name: '가장 긴 변' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /이대로 만들기/ }));
    expect(onConfirm.mock.calls[0]?.[0].output).toEqual({ maxDimensionMm: 50 });
  });

  it('같은 카드에 다른 해석이 오면 고친 값을 처음 값으로 되돌린다', () => {
    const onConfirm = vi.fn();
    const props = {
      onConfirm,
      submitting: false,
      error: null,
    };
    const { rerender } = render(
      <GenConfirm interpretation={interpretation()} {...props} />,
    );
    fireEvent.click(screen.getByRole('radio', { name: '70mm' }));

    rerender(
      <GenConfirm
        interpretation={interpretation({
          interpretationId: 'int_2',
          plan: {
            generative: interpretation().plan!.generative,
            operations: [],
          },
        })}
        {...props}
      />,
    );

    expect(pressed('직접 입력')).toBe('true');
    expect(screen.queryByRole('button', { name: '달기' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /이대로 만들기/ }));
    expect(onConfirm.mock.calls[0]?.[0]).toMatchObject({
      output: { maxDimensionMm: 40 },
      interpretationId: 'int_2',
    });
  });

  it('올린 파일을 고칠 때는 원본 파일 이름을 보이고, 새로 만들 때는 보이지 않는다', () => {
    renderConfirm(
      interpretation({
        kind: 'SHAPE_EDIT',
        plan: {
          generative: {
            mode: 'SHAPE_EDIT',
            promptEn: 'Put a small crown on the horse head.',
          },
          operations: [],
        },
      }),
      { sourceName: 'chess_knight.stl' },
    );
    expect(screen.getByText('원본 · chess_knight.stl')).toBeTruthy();
    expect(
      screen.getByText('AI가 고친 부분은 세부 치수가 정확하지 않을 수 있어요.'),
    ).toBeTruthy();
    // 시험 표시는 색 없는 올린 파일의 형태 편집이라고 넘길 때만 (계약 C6)
    expect(screen.queryByText('모양 바꾸기는 시험 기능이에요.')).toBeNull();
    cleanup();

    renderConfirm(
      interpretation({
        kind: 'SHAPE_EDIT',
        plan: {
          generative: { mode: 'SHAPE_EDIT', promptEn: 'Round the edges.' },
          operations: [],
        },
      }),
      { sourceName: 'bracket_v3.stl', trial: true },
    );
    expect(screen.getByText('모양 바꾸기는 시험 기능이에요.')).toBeTruthy();
    cleanup();

    renderConfirm(undefined, { sourceName: 'chess_knight.stl' });
    expect(screen.queryByText(/원본 ·/)).toBeNull();
  });

  it('다시 열 때 고른 값(startDraft)으로 채운다', () => {
    renderConfirm(undefined, {
      startDraft: {
        size: '120',
        keyring: { kind: 'LOOP', enabled: false, hole: '4', band: '2' },
      },
    });

    expect(pressed('직접 입력')).toBe('true');
    expect(sizeInput().value).toBe('120');
    expect(pressed('달기')).toBe('false');
  });
});
describe('GenConfirm 키링 구멍 (KEYRING_HOLE, S15P31D110-371)', () => {
  it('키링 구멍 줄은 뚫기만 두고 치수 칸이 없으며, 자리는 모양을 보고 정한다고 알린다', () => {
    const { onConfirm } = renderConfirm(keyringHoleInterpretation());

    expect(screen.getByText('키링 구멍')).toBeTruthy();
    expect(pressed('뚫기')).toBe('true');
    expect(screen.queryByRole('button', { name: '달기' })).toBeNull();
    expect(
      screen.queryAllByRole('spinbutton').filter((el) => el !== sizeInput()),
    ).toHaveLength(0);
    expect(screen.getByText(/전체 크기는 정확히 맞춰요\./)).toBeTruthy();
    expect(
      screen.getByText('키링 구멍 자리는 모양을 보고 정해요.'),
    ).toBeTruthy();
    expect(screen.queryByText(/고리 구멍은 정확히/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /이대로 만들기/ }));
    expect(onConfirm).toHaveBeenCalledWith({
      plan: {
        generative: keyringHoleInterpretation().plan!.generative,
        operations: [{ op: 'KEYRING_HOLE' }],
      },
      output: { maxDimensionMm: 40 },
      interpretationId: 'int_keyring_hole',
    });
  });

  it('뚫기를 끄면 키링 구멍 없이 보내고 자리 안내를 숨긴다', () => {
    const { onConfirm } = renderConfirm(keyringHoleInterpretation());

    fireEvent.click(screen.getByRole('button', { name: '뚫기' }));

    expect(pressed('뚫기')).toBe('false');
    expect(
      screen.queryByText('키링 구멍 자리는 모양을 보고 정해요.'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /이대로 만들기/ }));
    expect(onConfirm.mock.calls[0]?.[0].plan.operations).toEqual([]);
  });

  it('크기를 고치면 다시 쓴 문장에 키링 구멍으로를 굵게 쓴다', () => {
    renderConfirm(keyringHoleInterpretation());

    fireEvent.click(screen.getByRole('radio', { name: '70mm' }));

    const line = summary(
      '아기 고양이 피규어 · 가장 긴 변 70mm · 키링 구멍으로 만들어요.',
    );
    expect(
      [...line.querySelectorAll('strong')].map((el) => el.textContent),
    ).toEqual(['아기 고양이 피규어', '70mm', '키링 구멍']);
  });

  it('키링 구멍만 뚫는 정밀 편집에서 뚫기를 끄면 보내지 않고 할 일을 보인다', () => {
    const { onConfirm } = renderConfirm(
      keyringHoleInterpretation({
        kind: 'PRECISE_EDIT',
        plan: { generative: null, operations: [{ op: 'KEYRING_HOLE' }] },
        warnings: [],
      }),
    );
    const make = () => screen.getByRole('button', { name: /이대로 만들기/ });

    fireEvent.click(screen.getByRole('button', { name: '뚫기' }));

    expect(make().hasAttribute('disabled')).toBe(true);
    const describedBy = make().getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe(
      '키링 구멍을 뚫거나 바꿀 점을 입력창에 적어주세요.',
    );
    fireEvent.click(make());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('다시 열 때 끈 상태(startDraft)를 지킨다', () => {
    renderConfirm(keyringHoleInterpretation(), {
      startDraft: { size: '40', keyring: { kind: 'HOLE', enabled: false } },
    });
    expect(pressed('뚫기')).toBe('false');
  });
});

describe('GenConfirmStage', () => {
  it('확인하는 동안 모델 자리에 걸리는 시간을 보인다', () => {
    render(<GenConfirmStage kind="GENERATE" />);

    expect(screen.getByText('확인하면 여기서 모양을 만들어요')).toBeTruthy();
    expect(screen.getByText('예상 시간 2~3분')).toBeTruthy();
  });
});
