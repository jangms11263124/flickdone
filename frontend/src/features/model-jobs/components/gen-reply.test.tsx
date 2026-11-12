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
      name: '보내기',
    });
    expect(send.disabled).toBe(true);

    fireEvent.change(screen.getByRole('textbox', { name: '답' }), {
      target: { value: '  하얀 고양이 ' },
    });
    fireEvent.click(send);

    expect(onAnswer).toHaveBeenCalledWith('하얀 고양이');
  });

  it('되물음: 답 칸은 아래 입력창과 같은 키로 보낸다 (Enter · Ctrl+Enter 보내기, Shift+Enter 줄바꿈)', () => {
    const { onAnswer } = renderReply(clarify);
    const answer = screen.getByRole('textbox', { name: '답' });
    fireEvent.change(answer, { target: { value: '앉아 있는 모습' } });

    expect(screen.getByText('Enter 보내기 · Shift+Enter 줄바꿈')).toBeTruthy();
    fireEvent.keyDown(answer, { key: 'Enter', shiftKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.keyDown(answer, { key: 'Enter', ctrlKey: true });
    expect(onAnswer).toHaveBeenCalledWith('앉아 있는 모습');
    fireEvent.keyDown(answer, { key: 'Enter' });
    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  it('되물음: 보내는 동안에는 다시 보내지 못한다', () => {
    const { onAnswer } = renderReply(clarify, { answering: true });
    const answer = screen.getByRole('textbox', { name: '답' });
    fireEvent.change(answer, { target: { value: '하얀 고양이' } });

    fireEvent.keyDown(answer, { key: 'Enter' });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('되물음: 처음 글과 합쳐 500자를 넘으면 보내지 않고 칸 아래에 바로 알린다', () => {
    const { onAnswer } = renderReply(clarify);
    const answer = screen.getByRole('textbox', { name: '답' });
    fireEvent.change(answer, {
      target: { value: '가'.repeat(MAX_MODEL_TEXT) },
    });

    fireEvent.keyDown(answer, { key: 'Enter' });

    expect(onAnswer).not.toHaveBeenCalled();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('답을 더 짧게 써주세요');
    expect(answer.getAttribute('aria-invalid')).toBe('true');
    expect(answer.getAttribute('aria-describedby')).toBe(alert.id);
    // 고치기 시작하면 오류를 거둔다
    fireEvent.change(answer, { target: { value: '하얀 고양이' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('색 요청: "색은 도색으로 정해요"와 서버 안내, 제작 조건으로 보내기 (299)', () => {
    const onOpenConditions = vi.fn();
    const message =
      '출력물은 레진 색(그레이 · 화이트 · 투명)으로 나와요. 다른 색은 제작 조건의 도색(단색)으로 한 가지 색만 칠할 수 있어요.';
    renderReply(unsupported('COLOR_IS_MATERIAL', message), {
      onOpenConditions,
    });

    expect(
      screen.getByRole('heading', { name: '색은 도색으로 정해요' }),
    ).toBeTruthy();
    expect(
      screen.getByText(/다른 색은 제작 조건의 도색\(단색\)으로/),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: '제작 조건에서 도색 보기' }),
    );
    expect(onOpenConditions).toHaveBeenCalledTimes(1);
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
    expect(onOpenConditions).toHaveBeenCalledTimes(1);
  });

  it("고치는 중에 새로 만들기를 적으면 서버 안내와 '새로운 모델 만들기' (369)", () => {
    const message = '새로 만들려면 지금 모양을 뺀 뒤 다시 적어 주세요.';
    const onStartOver = vi.fn();
    renderReply(unsupported('NEW_MODEL_NEEDS_RESET', message), {
      onStartOver,
    });

    expect(
      screen.getByRole('heading', { name: '지금 모양을 고치는 중이에요' }),
    ).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '새로운 모델 만들기' }));
    expect(onStartOver).toHaveBeenCalledTimes(1);
    cleanup();

    // 뺄 곳이 없는 화면은 안내만 둔다
    renderReply(unsupported('NEW_MODEL_NEEDS_RESET', message));
    expect(screen.queryAllByRole('button')).toHaveLength(0);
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
