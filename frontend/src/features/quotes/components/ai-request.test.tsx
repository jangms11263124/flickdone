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
import type { InterpretResult, ItemOptionsPatch } from '../api/quotes-api';
import { useQuoteInterpret } from '../hooks/use-quote-interpret';
import { editedKeys } from '../utils/interpret';
import { applyOptionsPatch } from '../utils/item-options';
import {
  FUTURE_DATE,
  catalog,
  draftQuote,
  interpretResult,
} from '../utils/test-interpret';
import { AiRequest } from './ai-request';

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const INTERPRET = 'POST /api/v1/quotes/Q-1/interpret';

type Saves = {
  onUpdateItem: (itemNo: number, patch: ItemOptionsPatch) => void;
  onDueDateChange: (date: string) => void;
};

/**
 * 제작 조건 화면처럼 훅 · 카드 · 견적 값을 잇는다. 저장은 화면 값을 먼저 바꾼다(use-draft-quote처럼).
 * 아래 칸에서 1번 재질 · 후처리를 고치는 버튼과, 저장 실패로 값을 되돌리는 버튼을 둔다
 */
function Screen({ saves }: Readonly<{ saves: Saves }>) {
  const ai = useQuoteInterpret('Q-1');
  const [quote, setQuote] = useState(draftQuote);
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
      />
    </>
  );
}

function renderScreen(respond: () => Response | Promise<Response>) {
  const calls = fakeBackend({ [INTERPRET]: respond });
  const saves = { onUpdateItem: vi.fn(), onDueDateChange: vi.fn() };
  render(<Screen saves={saves} />);
  return { calls, ...saves };
}

const requestBox = () => screen.getByLabelText('어떤 아이디어인가요?');
const ask = (text: string) => {
  fireEvent.change(requestBox(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'AI 제안 받기' }));
};
const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('AiRequest', () => {
  it('요청 글이 비어 있으면 보내지 않고 알린다', () => {
    const { calls } = renderScreen(() => json(200, interpretResult()));
    ask('   ');
    expect(screen.getByText('요청 글을 적어주세요')).toBeTruthy();
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('제안은 적용해야 저장하고, 요청 뒤 고친 칸은 한꺼번에 적용할 때 빼고 따로 적용한다', async () => {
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
        'AI가 요청 글을 읽고 있어요. 그동안 직접 골라도 돼요',
      ),
    ).toBeTruthy();
    // 해석을 기다리는 동안 고객이 1번 재질을 흰색으로 고쳤다
    click('재질 직접 고치기');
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
    expect(onUpdateItem).not.toHaveBeenCalled();
    expect(screen.getByText('“4개”')).toBeTruthy();
    expect(screen.getByText('직접 고친 칸이에요')).toBeTruthy();

    click('제안 적용');
    expect(onUpdateItem).toHaveBeenCalledTimes(1);
    expect(onUpdateItem).toHaveBeenCalledWith(1, { quantity: 4 });
    expect(onDueDateChange).toHaveBeenCalledWith(FUTURE_DATE);
    expect(screen.queryByText('“4개”')).toBeNull();

    // 고강도는 도색 · 0.05mm를 못 써서 함께 뺀다 (재질 카드를 고를 때와 같음)
    click('재질 제안 적용');
    expect(onUpdateItem).toHaveBeenLastCalledWith(1, {
      materialCode: 'TOUGH',
      finishCodes: [],
      layerHeightMm: null,
    });
    expect(screen.getByText('제안을 적용했어요')).toBeTruthy();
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
    expect(screen.queryByRole('button', { name: '제안 적용' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: '후처리 제안 적용' }),
    ).toBeNull();
    expect(onUpdateItem).not.toHaveBeenCalled();
  });

  it('고객이 고친 후처리가 빠지는 재질 제안은 한꺼번에 적용하지 않고 따로 적용한다', async () => {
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

    expect(screen.getByText('직접 고친 후처리가 바뀌어요')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '제안 적용' })).toBeNull();
    click('재질 제안 적용');
    expect(onUpdateItem).toHaveBeenCalledWith(1, {
      materialCode: 'TOUGH',
      finishCodes: ['SANDING'],
      layerHeightMm: null,
    });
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
    click('제안 적용');
    expect(screen.getByText('제안을 적용했어요')).toBeTruthy();

    click('저장 실패로 되돌리기');
    expect(screen.getByRole('button', { name: '제안 적용' })).toBeTruthy();
    expect(screen.queryByText('제안을 적용했어요')).toBeNull();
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
    const { calls, onUpdateItem, onDueDateChange } = renderScreen(() =>
      json(200, results.shift()),
    );
    ask('두 개 다 만들어주세요');
    await screen.findByText('답이 필요해요');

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
    click('답하고 다시 제안 받기');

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
          missing: [{ itemNo: 2, field: 'quantity' }],
        }),
      ),
    );
    ask('흰색');
    expect(
      await screen.findByText(
        '남은 칸은 직접 골라주세요. 견적을 받으면 운영자가 확인하고 알려드려요.',
        { exact: false },
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '다시 제안 받기' }),
    ).toHaveProperty('disabled', true);
    expect(screen.getByText('수량을 적어주세요')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '답하고 다시 제안 받기' }),
    ).toBeNull();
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
