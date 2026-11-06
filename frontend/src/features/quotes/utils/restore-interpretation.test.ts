import { describe, expect, it } from 'vitest';
import { interpretState, restoredResult } from './restore-interpretation';
import {
  draftQuote,
  draftWith,
  interpretResult,
  interpretation,
} from './test-interpret';

// 서버가 누락마다 만드는 질문과 그 밖의 질문 (개인정보를 가려 저장한 값 그대로)
const QUESTIONS = [
  '2번 품목의 재질을 알려 주세요.',
  '[연락처]로 연락드려도 될까요?',
];

describe('restoredResult', () => {
  it('질문은 받은 그대로 두고, 저장하지 않는 품목별 제안 · 누락 · 모순은 비운다', () => {
    const quote = { ...draftQuote(), needsReview: true };
    const result = restoredResult(
      interpretation({ round: 1, questions: QUESTIONS }),
      quote,
    );

    expect(result).toMatchObject({
      items: [],
      missing: [],
      conflicts: [],
      questions: QUESTIONS,
      manualInputRequired: false,
      roundLimitReached: false,
      needsReview: true,
      round: 1,
    });
  });

  it('해석 뒤 견적이 바뀌었으면(판이 다름) 질문을 숨기고, 판을 모르면(null) 숨기지 않는다', () => {
    const quote = { ...draftQuote(), baseVersion: 'v2' };

    expect(
      restoredResult(
        interpretation({ baseVersion: 'v1', questions: QUESTIONS }),
        quote,
      ).questions,
    ).toEqual([]);
    expect(
      restoredResult(
        interpretation({ baseVersion: null, questions: QUESTIONS }),
        quote,
      ).questions,
    ).toEqual(QUESTIONS);
  });

  it('그 회차의 제안을 화면이 채워 바뀐 판이면 바뀌지 않은 것으로 보고 질문을 둔다', () => {
    const quote = { ...draftQuote(), baseVersion: 'v3' };
    const saved = interpretation({
      round: 1,
      baseVersion: 'v1',
      questions: QUESTIONS,
    });

    expect(
      restoredResult(saved, quote, { round: 1, baseVersion: 'v3' }).questions,
    ).toEqual(QUESTIONS);
    // 채운 뒤 고객이 또 고쳤거나(판이 다름) 다른 회차를 채운 기록이면 숨긴다
    expect(
      restoredResult(saved, quote, { round: 1, baseVersion: 'v2' }).questions,
    ).toEqual([]);
    expect(
      restoredResult(saved, quote, { round: 2, baseVersion: 'v3' }).questions,
    ).toEqual([]);
  });

  it('회차 한도에 닿았거나 직접 입력해야 하면 질문 대신 직접 입력 안내를 보이게 질문을 비운다', () => {
    const limit = restoredResult(
      interpretation({
        round: 2,
        roundLimitReached: true,
        questions: QUESTIONS,
      }),
      draftQuote(),
    );
    expect(limit).toMatchObject({
      questions: [],
      roundLimitReached: true,
      manualInputRequired: true,
    });

    const failed = restoredResult(
      interpretation({ manualInputRequired: true, questions: QUESTIONS }),
      draftQuote(),
    );
    expect(failed).toMatchObject({
      questions: [],
      manualInputRequired: true,
    });
  });
});

describe('interpretState', () => {
  it('해석한 적이 없으면 보일 결과가 없다', () => {
    expect(interpretState(draftWith(null), null)).toEqual({
      result: null,
      restored: false,
      waiting: false,
    });
    expect(interpretState(null, null).result).toBeNull();
  });

  it('새로고침 뒤에는 조회 응답의 마지막 회차를 되살린다', () => {
    const state = interpretState(
      draftWith(interpretation({ questions: QUESTIONS })),
      null,
    );

    expect(state.restored).toBe(true);
    expect(state.waiting).toBe(false);
    expect(state.result?.questions).toEqual(QUESTIONS);
  });

  it('그 회차가 진행 중이면 결과 없이 기다린다', () => {
    const state = interpretState(
      draftWith(
        interpretation({ round: 2, inProgress: true, baseVersion: null }),
      ),
      null,
    );

    expect(state).toEqual({ result: null, restored: false, waiting: true });
  });

  it('이 화면에서 받은 결과는 같은 회차 이후면 그대로 보이고, 조회 응답이 더 나중 회차면 그쪽을 따른다', () => {
    const received = interpretResult({ round: 2 });

    expect(
      interpretState(draftWith(interpretation({ round: 2 })), received),
    ).toEqual({ result: received, restored: false, waiting: false });
    // 다른 탭에서 3회차를 보냈다
    expect(
      interpretState(
        draftWith(interpretation({ round: 3, inProgress: true })),
        received,
      ),
    ).toEqual({ result: received, restored: false, waiting: true });
    expect(
      interpretState(draftWith(interpretation({ round: 3 })), received)
        .restored,
    ).toBe(true);
  });
});
