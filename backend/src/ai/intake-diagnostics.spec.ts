import {
  intakeExtraction,
  intakeInput,
} from '../../test/support/intake.fixture';
import { toProposal } from './intake-diagnostics';
import { findKeywords } from './intake-keywords';
import { validOptions } from './intake.types';
import { shouldReviewIntake } from './intake-review';
import { AiIntakeService } from './intake.service';

describe('106 누락·충돌·키워드·회차 검토', () => {
  it('재질 변경과 기존 후공정 충돌은 보류하고 모든 대안을 유효한 PATCH로 준다', () => {
    const input = intakeInput();
    input.items[0]!.current = {
      materialCode: 'STD_GREY',
      quantity: 1,
      finishCodes: ['PAINTING'],
      layerHeightMm: 0.1,
    };
    const result = toProposal(intakeExtraction(), input);
    expect(result.items[0]?.fields).toEqual({ quantity: 2 });
    expect(result.conflicts[0]?.options).toHaveLength(3);
    for (const choice of result.conflicts[0]!.choices) {
      expect(
        validOptions({ ...input.items[0]!.current, ...choice.fields }, input),
      ).toBe(true);
    }
    expect(
      result.conflicts[0]?.choices.some(
        (choice) =>
          choice.fields.materialCode === 'CLEAR' &&
          choice.fields.finishCodes?.length === 0,
      ),
    ).toBe(true);
  });
  it('적층 높이 변경 대안에서 null은 기존 높이 해제를 뜻한다', () => {
    const input = intakeInput();
    input.materials[1]!.layerHeightsMm = [0.1];
    input.items[0]!.current = {
      materialCode: 'STD_GREY',
      quantity: 1,
      finishCodes: [],
      layerHeightMm: 0.05,
    };
    const result = toProposal(intakeExtraction(), input);
    const change = result.conflicts[0]!.choices.find(
      (choice) => choice.fields.materialCode === 'CLEAR',
    );
    expect(change?.fields.layerHeightMm).toBeNull();
    expect(
      validOptions({ ...input.items[0]!.current, ...change!.fields }, input),
    ).toBe(true);
  });
  it('정책 등록 키워드만 탐지하고 공백·대소문자를 정규화한다', () => {
    const input = intakeInput();
    input.text = '식품접촉 부품, 의료 인증, 목록 밖 위험 표현';
    expect(findKeywords(input)).toEqual(['의료', '식품 접촉', '인증']);
    expect(toProposal(intakeExtraction(), input).flaggedKeywords).not.toContain(
      '위험',
    );
  });

  it('현재 옵션으로 해결한 재질은 다시 묻지 않고 남은 수량만 묻는다', () => {
    const input = intakeInput();
    input.items[0]!.current.materialCode = 'STD_GREY';
    const result = toProposal(
      intakeExtraction({
        material: null,
        quantity: null,
        raw_fields: {
          material: null,
          quantity: null,
          finishes: null,
          due: null,
        },
      }),
      input,
    );
    expect(result.missing).toEqual([{ itemNo: 1, field: 'quantity' }]);
    expect(result.questions).toEqual(['1번 품목의 수량을 알려 주세요.']);
  });
  it('회차 상한 이전에는 미해결만으로 검토하지 않고 상한이면 검토한다', () => {
    const proposal = toProposal(
      intakeExtraction({ material: null, quantity: null }),
      intakeInput(),
    );
    const input = {
      alreadyNeedsReview: false,
      specUnreviewed: false,
      round: 1,
      maxRounds: 2,
      proposal,
      manualInputRequired: false,
      stale: false,
    };
    expect(shouldReviewIntake(input)).toBe(false);
    expect(shouldReviewIntake({ ...input, round: 2 })).toBe(true);
  });
  it('모델 실패 시에도 이전 답변과 메모의 정책 키워드를 검사한다', async () => {
    const input = intakeInput();
    input.history = [{ round: 1, questions: [], answer: '식품접촉 용도' }];
    input.keywordTexts = ['의료 인증'];
    const complete = jest.fn().mockRejectedValue(new Error('transport failed'));
    const result = await new AiIntakeService({ complete }).parseOrderRequest(
      input,
    );
    expect(result.manualInputRequired).toBe(true);
    expect(result.flaggedKeywords).toEqual(['의료', '식품 접촉', '인증']);
  });
});
