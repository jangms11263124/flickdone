// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelInterpretation } from '../api/contract';
import { interpretation } from '../utils/test-model-job';
import { MAX_MODEL_TEXT } from '../api/contract';
import { GenReply } from './gen-reply';

afterEach(cleanup);

function renderReply(
  interp: ModelInterpretation,
  props: Partial<Parameters<typeof GenReply>[0]> = {},
) {
  const handlers = {
    onAnswer: vi.fn(),
  };
  render(
    <GenReply
      interpretation={interp}
      text="귀여운 거 만들어 줘"
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

const clarify = interpretation({
  kind: 'NEEDS_CLARIFICATION',
  plan: null,
  questionsKo: ['어떤 동물인가요?', '크기는 어느 정도인가요?'],
  warnings: [],
});

const unsupported = (code: string, message: string) =>
  interpretation({
    kind: 'UNSUPPORTED',
    plan: null,
    warnings: [{ code, message }],
  });

describe('GenReply', () => {
  it('되물음: 질문을 보이고, 답이 있을 때만 보낼 수 있다', () => {
    const { onAnswer } = renderReply(clarify);

    expect(
      screen.getByRole('heading', { name: '조금 더 알려주세요' }),
    ).toBeTruthy();
    expect(screen.getByText('어떤 동물인가요?')).toBeTruthy();
    expect(screen.getByText('크기는 어느 정도인가요?')).toBeTruthy();
    const send = screen.getByRole<HTMLButtonElement>('button', {
      name: '답 보내기',
    });
    expect(send.disabled).toBe(true);

    fireEvent.change(screen.getByRole('textbox', { name: '답' }), {
      target: { value: '하얀 고양이' },
    });
    fireEvent.click(send);

    expect(onAnswer).toHaveBeenCalledWith('하얀 고양이');
  });

  it('되물음: 처음 글과 합쳐 500자를 넘으면 보내지 않는다', () => {
    const { onAnswer } = renderReply(clarify);
    fireEvent.change(screen.getByRole('textbox', { name: '답' }), {
      target: { value: '가'.repeat(MAX_MODEL_TEXT) },
    });

    fireEvent.click(screen.getByRole('button', { name: '답 보내기' }));

    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getByText('답을 더 짧게 써주세요')).toBeTruthy();
  });

  it('색 요청: "색은 재질에서 골라요"와 와이어프레임 안내, 제작 조건으로 보내기', () => {
    const onOpenConditions = vi.fn();
    renderReply(
      unsupported('COLOR_IS_MATERIAL', '출력물 색은 재질 선택에서 정해요.'),
      { onOpenConditions },
    );

    expect(
      screen.getByRole('heading', { name: '색은 재질에서 골라요' }),
    ).toBeTruthy();
    expect(
      screen.getByText(/출력물은 한 가지 색 레진으로 만들어요\./),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: '제작 조건에서 재질 보기' }),
    );
    // 재질 칸을 바로 보이게 한다 (와이어프레임 EditUploaded "제작 조건에서 재질 보기")
    expect(onOpenConditions).toHaveBeenCalledWith('material');
    expect(screen.queryByRole('button', { name: '글 고치기' })).toBeNull();
  });

  it('조건 요청은 서버 안내를 그대로 보이고 제작 조건 보기', () => {
    const onOpenConditions = vi.fn();
    renderReply(
      unsupported(
        'ORDER_OPTION',
        '수량 · 재질은 제작 설정에서 고를 수 있어요.',
      ),
      { onOpenConditions },
    );

    expect(
      screen.getByRole('heading', { name: '조건은 제작 조건에서 골라요' }),
    ).toBeTruthy();
    expect(
      screen.getByText('수량 · 재질은 제작 설정에서 고를 수 있어요.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '제작 조건 보기' }));
    expect(onOpenConditions).toHaveBeenCalledWith(undefined);
  });

  it('안전 검사 거절 · 모르는 이유는 버튼 없이 안내만 둔다', () => {
    renderReply(unsupported('CONTENT_REJECTED', '만들 수 없는 물건이에요.'));

    expect(
      screen.getByRole('heading', { name: '만들 수 없는 요청이에요' }),
    ).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    cleanup();

    renderReply(unsupported('OUT_OF_SCOPE', ''));
    expect(
      screen.getByRole('heading', { name: '만들 모양을 적어주세요' }),
    ).toBeTruthy();
  });
});
