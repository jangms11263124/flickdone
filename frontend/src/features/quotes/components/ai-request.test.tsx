// @vitest-environment jsdom
import { useState } from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import type {
  DraftQuote,
  InterpretResult,
  ItemOptionsPatch,
} from '../api/quotes-api';
import { useQuoteInterpret } from '../hooks/use-quote-interpret';
import { editedKeys } from '../utils/interpret';
import { applyOptionsPatch } from '../utils/item-options';
import {
  FUTURE_DATE,
  catalog,
  draftQuote,
  draftWith,
  interpretResult,
  interpretation,
} from '../utils/test-interpret';
import { AiRequest } from './ai-request';

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const INTERPRET = 'POST /api/v1/quotes/Q-1/interpret';

type Saves = {
  onUpdateItem: (itemNo: number, patch: ItemOptionsPatch) => void;
  onDueDateChange: (date: string | null) => void;
  onSelectItem: (itemNo: number) => void;
};

/**
 * 제작 조건 화면처럼 훅 · 카드 · 견적 값을 잇는다. 저장은 화면 값을 먼저 바꾼다(use-draft-quote처럼).
 * 아래 칸에서 1번 재질 · 후처리를 고치는 버튼과, 저장 실패로 값을 되돌리는 버튼을 둔다
 */
function Screen({
  saves,
  initial,
  sendWait,
}: Readonly<{ saves: Saves; initial: DraftQuote; sendWait?: string }>) {
  const [quote, setQuote] = useState(initial);
  // 새로고침 뒤처럼 견적에 마지막 해석 회차(interpretation)가 붙어 있으면 그것으로 되살린다
  const ai = useQuoteInterpret('Q-1', { quote });
  const edit = (patch: ItemOptionsPatch) => {
    ai.markEdited(editedKeys(quote.items[0], patch));
    setQuote((prev) => applyOptionsPatch(prev, 1, patch));
  };
  return (
    <>
      <button type="button" onClick={() => edit({ materialCode: 'STD_WHITE' })}>
        재질 직접 고치기
      </button>
      <button
        type="button"
        onClick={() => edit({ finishCodes: ['PAINTING', 'SANDING'] })}
      >
        후처리 직접 고치기
      </button>
      <button type="button" onClick={() => setQuote(draftQuote())}>
        저장 실패로 되돌리기
      </button>
      <AiRequest
        ai={ai}
        quote={quote}
        catalog={catalog}
        onUpdateItem={(itemNo, patch) => {
          saves.onUpdateItem(itemNo, patch);
          setQuote((prev) => applyOptionsPatch(prev, itemNo, patch));
        }}
        onDueDateChange={(date) => {
          saves.onDueDateChange(date);
          setQuote((prev) => ({ ...prev, requestedDueDate: date }));
        }}
        onSelectItem={saves.onSelectItem}
        sendDisabled={sendWait !== undefined}
        sendWait={sendWait}
      />
    </>
  );
}

function renderScreen(
  respond: () => Response | Promise<Response>,
  initial = draftQuote(),
  { sendWait }: { sendWait?: string } = {},
) {
  const calls = fakeBackend({ [INTERPRET]: respond });
  const saves = {
    onUpdateItem: vi.fn(),
    onDueDateChange: vi.fn(),
    onSelectItem: vi.fn(),
  };
  const view = render(
    <Screen saves={saves} initial={initial} sendWait={sendWait} />,
  );
  return { calls, view, ...saves };
}

const requestBox = () => screen.getByLabelText('어떤 아이디어인가요?');
const write = (text: string) =>
  fireEvent.change(requestBox(), { target: { value: text } });
const ask = (text: string) => {
  write(text);
  fireEvent.click(screen.getByRole('button', { name: 'AI 제안 받기' }));
};
const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const isDisabled = (name: string) =>
  (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('AiRequest', () => {
  it('요청 글을 써야 버튼이 켜지고, 받은 뒤에는 요청 글을 접었다가 고쳐야 다시 받을 수 있다', async () => {
    const { calls } = renderScreen(() => json(200, interpretResult()));
    expect(isDisabled('AI 제안 받기')).toBe(true);
    write('   ');
    expect(isDisabled('AI 제안 받기')).toBe(true);

    ask('흰색으로');
    await waitFor(() => expect(countCalls(calls, INTERPRET)).toBe(1));
    // 결과를 받으면 요청 글은 한 줄로 접어 입력 칸을 하나만 보인다
    await screen.findByRole('button', { name: '요청 글 고치기' });
    expect(
      screen.queryByRole('textbox', { name: '어떤 아이디어인가요?' }),
    ).toBeNull();
    expect(screen.getByText('흰색으로')).toBeTruthy();

    click('요청 글 고치기');
    expect(document.activeElement).toBe(requestBox());
    // 같은 글을 다시 보내면 결과는 같고 물어볼 횟수만 준다
    expect(isDisabled('다시 제안 받기')).toBe(true);
    write('흰색으로 3개');
    expect(isDisabled('다시 제안 받기')).toBe(false);
    click('요청 글 고치기 취소'); // 고치던 글을 버리고 다시 접는다
    expect(screen.getByText('흰색으로')).toBeTruthy();
    expect(countCalls(calls, INTERPRET)).toBe(1);
  });

  it('제안을 받지 못한 응답(조건 바뀜)이면 요청 글을 펴 둔 채 같은 글로 다시 받을 수 있다', async () => {
    const results = [
      interpretResult({ stale: true, manualInputRequired: true }),
      interpretResult({ round: 2 }),
    ];
    const { calls } = renderScreen(() => json(200, results.shift()));
    ask('흰색으로');
    expect(
      await screen.findByText('해석하는 동안 조건이 바뀌었어요.'),
    ).toBeTruthy();
    expect(requestBox()).toBeTruthy();
    expect(isDisabled('다시 제안 받기')).toBe(false);

    click('다시 제안 받기');
    await waitFor(() => expect(countCalls(calls, INTERPRET)).toBe(2));
    expect(calls[1].body).toEqual({ text: '흰색으로' });
  });

  it('"답 보내기"로 받은 결과가 조건 바뀜이어도 같은 요청 글로 다시 받을 수 있다', async () => {
    const results = [
      interpretResult({ round: 1, questions: ['도색 색상을 알려 주세요.'] }),
      interpretResult({ round: 2, stale: true, manualInputRequired: true }),
    ];
    renderScreen(() => json(200, results.shift()));
    ask('흰색으로');
    await screen.findByText('답이 필요해요');
    fireEvent.change(screen.getByLabelText('직접 답하기'), {
      target: { value: '검정이요' },
    });
    click('답 보내기');

    expect(
      await screen.findByText('해석하는 동안 조건이 바뀌었어요.'),
    ).toBeTruthy();
    expect(requestBox()).toBeTruthy(); // 접혀 있던 요청 글이 펴진다
    expect(isDisabled('다시 제안 받기')).toBe(false);
  });

  it('파일 올리기 · 분석 중에는 해석을 보내지 않고 까닭을 보인다 (겹치면 결과가 버려지고 회차만 쓰인다)', () => {
    const { calls } = renderScreen(
      () => json(200, interpretResult()),
      draftQuote(),
      { sendWait: '파일 분석이 끝나면 보낼 수 있어요' },
    );
    write('흰색으로');
    expect(isDisabled('AI 제안 받기')).toBe(true);
    expect(screen.getByText('파일 분석이 끝나면 보낼 수 있어요')).toBeTruthy();
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('제안은 적용해야 저장하고, 요청 뒤 고친 칸의 제안은 보여 주지 않는다', async () => {
    let respond!: (result: InterpretResult) => void;
    const { onUpdateItem, onDueDateChange } = renderScreen(
      () =>
        new Promise((resolve) => {
          respond = (result) => resolve(json(200, result));
        }),
    );
    ask('하얀 걸로 4개, 다음 주 금요일까지');
    expect(
      await screen.findByText(
        'AI가 요청 글을 읽고 있어요. 다 읽으면 조건을 고칠 수 있어요.',
      ),
    ).toBeTruthy();
    respond(
      interpretResult({
        items: [
          {
            itemNo: 1,
            fields: { materialCode: 'TOUGH', quantity: 4 },
            evidence: { quantity: { quote: '4개' } },
          },
        ],
        common: { requestedDueDate: FUTURE_DATE, evidence: {} },
      }),
    );

    await screen.findByText('AI 제안');
    expect(screen.getByText('고강도(Tough)')).toBeTruthy();
    // 결과를 받은 뒤 고객이 1번 재질을 흰색으로 고쳤다
    click('재질 직접 고치기');
    expect(onUpdateItem).not.toHaveBeenCalled();
    expect(screen.getByText('4개')).toBeTruthy();
    expect(screen.queryByText('“4개”')).toBeNull(); // 요청 글의 근거는 보이지 않는다
    expect(screen.queryByText('고강도(Tough)')).toBeNull(); // 고객이 고친 재질
    // 견적 전체에 걸리는 희망 수령일은 파일 이름 없이 맨 위에
    const due = screen.getByText('희망 수령일');
    const file = screen.getByRole('button', { name: 'bracket.stl' });
    expect(
      due.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    click('제안대로 바꾸기');
    expect(onUpdateItem).toHaveBeenCalledTimes(1);
    expect(onUpdateItem).toHaveBeenCalledWith(1, { quantity: 4 });
    expect(onDueDateChange).toHaveBeenCalledWith(FUTURE_DATE);
    expect(screen.queryByText('4개')).toBeNull();
    const message = screen.getByText('희망 수령일 · 수량을 바꿨어요');
    // 누른 버튼이 사라져도 키보드 자리를 잃지 않게 안내로 옮긴다
    expect(document.activeElement).toBe(message);

    // 되돌리면 바꾸기 전 값으로 다시 저장하고 제안이 다시 보인다
    click('되돌리기');
    expect(onUpdateItem).toHaveBeenLastCalledWith(1, { quantity: 2 });
    expect(onDueDateChange).toHaveBeenLastCalledWith(null);
    expect(screen.getByText('4개')).toBeTruthy();
    expect(screen.queryByText('희망 수령일 · 수량을 바꿨어요')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '제안대로 바꾸기' }),
    );
  });

  it('고른 재질에 못 쓰는 후처리 제안은 적용하지 않아 기존 후처리를 지우지 않는다', async () => {
    const { onUpdateItem } = renderScreen(() =>
      json(
        200,
        interpretResult({
          items: [
            {
              itemNo: 1,
              fields: { materialCode: 'CLEAR', finishCodes: ['CLEAR_COAT'] },
              evidence: {},
            },
          ],
        }),
      ),
    );
    ask('투명하게, 코팅해주세요');
    await screen.findByText('AI 제안');
    click('재질 직접 고치기'); // 요청 뒤에 고객이 흰색으로 고침

    expect(screen.getByText('고른 재질에는 쓸 수 없어요')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '제안대로 바꾸기' }),
    ).toBeNull();
    expect(onUpdateItem).not.toHaveBeenCalled();
  });

  it('쓸 수 없는 제안이 남아도 바꾼 칸을 알린다', async () => {
    const { onUpdateItem } = renderScreen(() =>
      json(
        200,
        interpretResult({
          items: [
            {
              itemNo: 1,
              fields: { quantity: 4, finishCodes: ['CLEAR_COAT'] },
              evidence: {},
            },
          ],
        }),
      ),
    );
    ask('4개, 투명 코팅');
    await screen.findByText('AI 제안');
    click('제안대로 바꾸기');

    expect(onUpdateItem).toHaveBeenCalledWith(1, { quantity: 4 });
    expect(screen.getByText('수량을 바꿨어요')).toBeTruthy();
    expect(screen.getByText('고른 재질에는 쓸 수 없어요')).toBeTruthy();
  });

  it('고객이 고친 후처리가 빠지는 재질 제안은 보여 주지 않는다', async () => {
    const { onUpdateItem } = renderScreen(() =>
      json(
        200,
        interpretResult({
          items: [
            { itemNo: 1, fields: { materialCode: 'TOUGH' }, evidence: {} },
          ],
        }),
      ),
    );
    ask('튼튼하게');
    await screen.findByText('AI 제안');
    // 요청 뒤에 고객이 도색 · 연마를 골랐다. 고강도는 도색을 못 쓴다
    click('후처리 직접 고치기');

    expect(screen.queryByText('고강도(Tough)')).toBeNull();
    expect(screen.getByText('지금 조건과 다른 제안이 없어요')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '제안대로 바꾸기' }),
    ).toBeNull();
    expect(onUpdateItem).not.toHaveBeenCalled();
  });

  it('저장이 실패해 값이 되돌아가면 제안이 다시 보인다', async () => {
    renderScreen(() =>
      json(
        200,
        interpretResult({
          items: [{ itemNo: 1, fields: { quantity: 4 }, evidence: {} }],
        }),
      ),
    );
    ask('4개');
    await screen.findByText('AI 제안');
    click('제안대로 바꾸기');
    expect(screen.getByText('수량을 바꿨어요')).toBeTruthy();

    click('저장 실패로 되돌리기');
    expect(
      screen.getByRole('button', { name: '제안대로 바꾸기' }),
    ).toBeTruthy();
    expect(screen.queryByText('수량을 바꿨어요')).toBeNull();
  });

  it('파일이 하나면 제안 · 물음에 파일 이름을 붙이지 않는다', async () => {
    const single = draftQuote();
    single.items = single.items.slice(0, 1);
    renderScreen(
      () =>
        json(
          200,
          interpretResult({
            items: [{ itemNo: 1, fields: { quantity: 4 }, evidence: {} }],
            questions: ['도색 색상을 알려 주세요.'],
          }),
        ),
      single,
    );
    ask('4개, 도색');
    await screen.findByText('AI 제안');
    expect(screen.getByText('4개')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'bracket.stl' })).toBeNull();
    expect(screen.getByText('도색 색상을 알려 주세요.')).toBeTruthy();
  });

  it('버튼으로 답할 수 있는 물음만 있으면 직접 답하는 칸을 보이지 않는다', async () => {
    renderScreen(() =>
      json(
        200,
        interpretResult({ missing: [{ itemNo: 2, field: 'materialCode' }] }),
      ),
    );
    ask('뚜껑도 만들어주세요');
    await screen.findByText('답이 필요해요');
    expect(screen.queryByLabelText('직접 답하기')).toBeNull();
    expect(isDisabled('답 보내기')).toBe(true);
    click('투명');
    expect(isDisabled('답 보내기')).toBe(false);
  });

  it('되물음은 선택지로 답하고, 고른 답과 직접 쓴 답으로 다시 해석한다', async () => {
    const results = [
      interpretResult({
        round: 1,
        missing: [{ itemNo: 2, field: 'materialCode' }],
        conflicts: [
          {
            field: 'requestedDueDate',
            message: '품목별 희망 납기가 다릅니다. 공통 납기를 선택해 주세요.',
            options: [FUTURE_DATE, '2099-11-13'],
            choices: [],
          },
        ],
        questions: ['도색 색상을 알려 주세요.'],
      }),
      interpretResult({ round: 2 }),
    ];
    const { calls, onUpdateItem, onDueDateChange, onSelectItem } = renderScreen(
      () => json(200, results.shift()),
    );
    ask('두 개 다 만들어주세요');
    await screen.findByText('답이 필요해요');
    expect(isDisabled('답 보내기')).toBe(true); // 아직 보낼 답이 없다

    // 파일 이름을 누르면 그 파일을 고른다
    click('lid.stl');
    expect(onSelectItem).toHaveBeenCalledWith(2);

    click('고강도(Tough)');
    expect(onUpdateItem).toHaveBeenCalledWith(2, {
      materialCode: 'TOUGH',
      finishCodes: [],
      layerHeightMm: null,
    });
    click(FUTURE_DATE);
    expect(onDueDateChange).toHaveBeenCalledWith(FUTURE_DATE);
    expect(
      screen
        .getByRole('button', { name: FUTURE_DATE })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.change(screen.getByLabelText('직접 답하기'), {
      target: { value: '도색은 검정이요' },
    });
    click('답 보내기');

    await waitFor(() => expect(countCalls(calls, INTERPRET)).toBe(2));
    expect(calls[1].body).toEqual({
      text: [
        'lid.stl 재질: 고강도(Tough)',
        `희망 수령일: ${FUTURE_DATE}`,
        '도색은 검정이요',
      ].join('\n'),
    });
    await waitFor(() => expect(screen.queryByText('답이 필요해요')).toBeNull());
  });

  it('회차 한도에 닿으면 운영자 확인을 안내하고 다시 해석하지 않는다', async () => {
    renderScreen(() =>
      json(
        200,
        interpretResult({
          roundLimitReached: true,
          manualInputRequired: true,
          needsReview: true,
          missing: [{ itemNo: 2, field: 'quantity' }],
        }),
      ),
    );
    ask('흰색');
    expect(
      await screen.findByText(
        '남은 칸은 직접 골라주세요. 견적을 받으면 운영자가 한 번 더 확인해요.',
        { exact: false },
      ),
    ).toBeTruthy();
    // 요청 글은 접힌 채 고칠 수 없고, 답도 보낼 수 없다
    expect(screen.queryByRole('button', { name: '다시 제안 받기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '요청 글 고치기' })).toBeNull();
    expect(
      screen.getByText('수량을 적어주세요', { exact: false }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '답 보내기' })).toBeNull();
  });

  it('AI 설정이 없으면 직접 고르라고 알린다', async () => {
    renderScreen(() => apiError(503, 'AI_POLICY_NOT_CONFIGURED'));
    ask('흰색');
    expect((await screen.findByRole('alert')).textContent).toBe(
      '지금은 AI 제안을 쓸 수 없어요. 조건을 직접 골라주세요.',
    );
    expect(screen.getByRole('button', { name: 'AI 제안 받기' })).toHaveProperty(
      'disabled',
      false,
    );
  });
});

describe('AiRequest 새로고침 뒤', () => {
  // 개인정보를 가려 저장한 질문과 서버가 누락마다 만드는 질문 (받은 그대로 보인다)
  const QUESTIONS = [
    '[이름]님, 원하는 색을 알려 주세요.',
    '2번 품목의 수량을 알려 주세요.',
  ];

  it('마지막 회차의 질문을 되살려 직접 답할 수 있고, 화면을 열 때 interpret를 부르지 않는다', async () => {
    const { calls } = renderScreen(
      () => json(200, interpretResult({ round: 2 })),
      draftWith(interpretation({ round: 1, questions: QUESTIONS })),
    );

    expect(screen.getByText('답이 필요해요')).toBeTruthy();
    for (const question of QUESTIONS) {
      expect(screen.getByText(question)).toBeTruthy();
    }
    // 제안은 저장하지 않아 되살리지 않는다. "다른 제안이 없어요"로 오해하게 두지 않는다
    expect(screen.queryByText('AI 제안')).toBeNull();
    expect(screen.queryByText('지금 조건과 다른 제안이 없어요')).toBeNull();
    // 보낸 요청 글은 남아 있지 않아 요청 글 칸을 펴 둔다
    expect(requestBox()).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '요청 글 고치기 취소' }),
    ).toBeNull();
    expect(countCalls(calls, INTERPRET)).toBe(0);

    fireEvent.change(screen.getByLabelText('직접 답하기'), {
      target: { value: '검정 3개요' },
    });
    click('답 보내기');
    await waitFor(() => expect(countCalls(calls, INTERPRET)).toBe(1));
    expect(calls[0].body).toEqual({ text: '검정 3개요' });
    await waitFor(() => expect(screen.queryByText('답이 필요해요')).toBeNull());
  });

  it('해석이 진행 중이면 읽는 중으로 보이고 보내지 않는다', () => {
    const { calls } = renderScreen(
      () => json(200, interpretResult()),
      draftWith(
        interpretation({ round: 2, inProgress: true, baseVersion: null }),
      ),
    );

    expect(screen.getByRole('status').textContent).toContain(
      'AI가 요청 글을 읽고 있어요.',
    );
    expect(
      (screen.getByLabelText('어떤 아이디어인가요?') as HTMLTextAreaElement)
        .disabled,
    ).toBe(true);
    expect(isDisabled('읽는 중')).toBe(true);
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('회차 한도에 닿았으면 질문 대신 직접 입력 안내를 보이고 요청 글 칸을 두지 않는다', () => {
    const { calls } = renderScreen(() => json(200, interpretResult()), {
      ...draftWith(
        interpretation({
          round: 2,
          questions: QUESTIONS,
          roundLimitReached: true,
        }),
      ),
      needsReview: true,
    });

    expect(screen.getByText('AI 제안은 여기까지예요.')).toBeTruthy();
    expect(
      screen.getByText(
        '남은 칸은 직접 골라주세요. 견적을 받으면 운영자가 한 번 더 확인해요.',
        { exact: false },
      ),
    ).toBeTruthy();
    expect(screen.queryByText(QUESTIONS[0])).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /제안 받기/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '답 보내기' })).toBeNull();
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('직접 입력해야 하는 회차면 안내하고, 보낸 요청 글은 남아 있지 않으니 그 말은 빼고 다시 받게 한다', async () => {
    const { calls } = renderScreen(
      () => json(200, interpretResult({ round: 2 })),
      draftWith(
        interpretation({ manualInputRequired: true, questions: QUESTIONS }),
      ),
    );

    expect(screen.getByText('AI가 요청을 해석하지 못했어요.')).toBeTruthy();
    expect(screen.queryByText('써주신 요청 글은 그대로 있어요.')).toBeNull();
    expect(screen.queryByText(QUESTIONS[0])).toBeNull();

    write('흰색 3개');
    click('다시 제안 받기');
    await waitFor(() => expect(countCalls(calls, INTERPRET)).toBe(1));
  });

  it('해석 뒤 조건이 바뀌었으면(판이 다름) 질문을 숨기고, 판을 모르면 숨기지 않는다', () => {
    renderScreen(() => json(200, interpretResult()), {
      ...draftWith(interpretation({ baseVersion: 'v1', questions: QUESTIONS })),
      baseVersion: 'v2',
    });

    expect(screen.queryByText('답이 필요해요')).toBeNull();
    expect(screen.queryByText(QUESTIONS[0])).toBeNull();
    // 받을 수 있는 제안 · 안내가 없으면 요청 글 칸만 남는다
    expect(requestBox()).toBeTruthy();
    expect(isDisabled('다시 제안 받기')).toBe(true);
    cleanup();

    renderScreen(() => json(200, interpretResult()), {
      ...draftWith(interpretation({ baseVersion: null, questions: QUESTIONS })),
      baseVersion: 'v2',
    });
    expect(screen.getByText(QUESTIONS[0])).toBeTruthy();
  });
});
