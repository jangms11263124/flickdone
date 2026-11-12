// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelInterpretation } from '../api/contract';
import { interpretation } from '../utils/test-model-job';
import { GenReply } from './gen-reply';

afterEach(cleanup);

function renderReply(
  interp: ModelInterpretation,
  props: Partial<Parameters<typeof GenReply>[0]> = {},
) {
  render(<GenReply interpretation={interp} {...props} />);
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
  it('되물음: 질문만 글로 보이고 카드 안에 답 칸은 없다(답은 아래 입력창, S15P31D110-370)', () => {
    renderReply(clarify);

    expect(
      screen.getByRole('heading', { name: '조금 더 알려주세요' }),
    ).toBeTruthy();
    expect(screen.getByText('어떤 동물인가요?')).toBeTruthy();
    expect(screen.getByText('크기는 어느 정도인가요?')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: '보내기' })).toBeNull();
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
