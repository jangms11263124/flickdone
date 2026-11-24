import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  intakeExtraction,
  intakeInput,
} from '../../test/support/intake.fixture';
import { toProposal } from './intake-adapter';
import { toProposal as diagnose } from './intake-diagnostics';
import { validateExtraction } from './intake-validation';
import { maskIntakeLog } from './intake-log';
import { maskEmails } from '@orinu/log-redaction';
import { AiIntakeService } from './intake.service';
import { extractionSchema } from './intake.types';
import { ModelQueue } from './qwen-intake.provider';
import { intakePrompt } from './intake-assets';

function fixtureItem<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('테스트의 첫 품목이 없습니다.');
  return value;
}

describe('팀 AI 계약 어댑터', () => {
  it('이메일 부분 문자열·여러 @와 기존 개인정보 마스킹을 유지한다', () => {
    for (const [input, expected] of [
      ['a+b@sub.example.com', '[EMAIL]'],
      ['a@b.com123', '[EMAIL]123'],
      ['a@b@c.com', 'a@[EMAIL]'],
      ['a@.com', 'a@.com'],
      ['a@..com', '[EMAIL]'],
      ['a@b.c1', 'a@b.c1'],
    ] as const)
      expect(maskEmails(input)).toBe(expected);
    const result = maskIntakeLog(
      'a@b.com 010-1234-5678 https://example.invalid Bearer abc 이름: 홍길동',
    );
    expect(result).toBe(
      '[EMAIL] [PHONE] [URL] Bearer [MASKED] 이름: [PERSONAL]',
    );
  });
  it('두께의 마지막 숫자·공백·대문자 단위와 기존 오류 판정을 유지한다', () => {
    for (const [suffix, expected] of [
      ['회색 3개', true],
      ['레이어 변경', false],
      ['정밀도 변경', false],
      ['적층 변경', false],
      ['0.05mm', false],
      ['0.05 \t MM', false],
      ['1 2mm', false],
      ['mm', true],
      ['9'.repeat(20000) + ' '.repeat(20000), true],
    ] as const) {
      const input = intakeInput();
      input.text += ' ' + suffix;
      expect(
        validateExtraction(
          intakeExtraction({ layer_height_mm: 0.05 }),
          input,
        ).includes('LAYER_WITHOUT_REQUEST'),
      ).toBe(expected);
    }
  });
  it('후공정 근거 검사는 순서와 무관하게 같은 코드를 비교하고 원본을 보존한다', () => {
    const input = intakeInput();
    input.text = '현재 옵션 그대로 진행해 주세요.';
    input.items[0]!.current = {
      materialCode: 'STD_GREY',
      quantity: 2,
      finishCodes: ['SANDING', 'PAINTING'],
      layerHeightMm: null,
    };
    const raw = intakeExtraction({
      material: 'STD_GREY',
      finishes: { mode: 'specified', codes: ['PAINTING', 'SANDING'] },
      raw_fields: { material: null, quantity: null, finishes: null, due: null },
    });
    const before = structuredClone({ input, raw });
    expect(validateExtraction(raw, input)).not.toContain(
      'FINISH_WITHOUT_EVIDENCE',
    );
    expect({ input, raw }).toEqual(before);
    raw.items[0]!.finishes.codes = ['SANDING', 'CLEAR_COAT'];
    expect(validateExtraction(raw, input)).toContain('FINISH_WITHOUT_EVIDENCE');
  });

  it('현재 확정 후공정을 그대로 유지할 때 새 원문을 요구하지 않는다', () => {
    const input = intakeInput();
    input.text = '직접 수정한 옵션 그대로 진행해 주세요.';
    input.items[0]!.current = {
      materialCode: 'STD_GREY',
      quantity: 7,
      finishCodes: ['SANDING'],
      layerHeightMm: null,
    };
    const raw = intakeExtraction({
      material: 'STD_GREY',
      quantity: 7,
      finishes: { mode: 'specified', codes: ['SANDING'] },
      raw_fields: { material: null, quantity: null, finishes: null, due: null },
    });
    expect(validateExtraction(raw, input)).toEqual([]);
    raw.items[0]!.finishes.codes = ['PAINTING'];
    expect(validateExtraction(raw, input)).toContain('FINISH_WITHOUT_EVIDENCE');
    expect(validateExtraction(raw, input)).toContain('STALE_FINISH_OVERRIDE');
  });
  it('r5 프롬프트와 별칭 원본을 변경 없이 포함한다', () => {
    expect(
      createHash('sha256')
        .update(
          readFileSync(
            join(__dirname, 'assets', 'service-prompt-r5.md'),
            'utf8',
          ).replaceAll('\r\n', '\n'),
        )
        .digest('hex'),
    ).toBe('3db2af85a581b45f2157114a09aec4100ef01c0fbaae64318d5517eaae70294c');
    expect(
      createHash('sha256')
        .update(
          readFileSync(
            join(__dirname, 'assets', 'aliases.json'),
            'utf8',
          ).replaceAll('\r\n', '\n'),
        )
        .digest('hex'),
    ).toBe('fb8dcaa453aba17f8204e4a8f3a2e184a65463a6fe2ee6592adb10960d6b11fe');
  });
  it('타입 검증 후 팀 fields·missing·evidence를 반환한다', () => {
    const input = intakeInput();
    const raw = extractionSchema.parse(intakeExtraction());
    expect(validateExtraction(raw, input)).toEqual([]);
    const result = toProposal(raw, input).proposal;
    expect(result.items[0]?.fields).toEqual({
      materialCode: 'CLEAR',
      quantity: 2,
    });
    expect(result.missing).toEqual([]);
    expect(result.items[0]?.evidence.materialCode?.quote).toBe('투명 레진');
  });
  it('새 답변에 없는 고객 수정값을 유지하고 합친 뒤 누락을 판단한다', () => {
    const input = intakeInput();
    input.items[0]!.current = {
      materialCode: 'STD_GREY',
      quantity: 7,
      finishCodes: ['SANDING'],
      layerHeightMm: 0.05,
    };
    const raw = intakeExtraction({
      material: null,
      quantity: null,
      raw_fields: { material: null, quantity: null, finishes: null, due: null },
    });
    const result = toProposal(raw, input).proposal;
    expect(result.items[0]?.fields).toEqual({});
    expect(result.missing).toEqual([]);
    expect(result.conflicts).toEqual([]);
  });
  it('파일 없는 정상 조건은 임시 후보로 보존한다', () => {
    const input = intakeInput();
    input.items = [];
    const raw = intakeExtraction({ line_ref: 'NEW-1', file_ref: null });
    expect(validateExtraction(raw, input)).toEqual([]);
    const result = toProposal(raw, input).proposal;
    expect(result.items).toEqual([]);
    expect(result.unboundCandidates[0]?.fields).toEqual({
      materialCode: 'CLEAR',
      quantity: 2,
    });
  });
  it('새로운 같은 파일 조건도 기존 품목 번호에 임의로 배정하지 않는다', () => {
    const input = intakeInput();
    const raw = intakeExtraction();
    raw.items.push({
      ...structuredClone(fixtureItem(raw.items[0])),
      line_ref: 'NEW-1',
    });
    expect(toProposal(raw, input).proposal.unboundCandidates).toHaveLength(1);
  });
  it('마스터에 없는 코드·가짜 파일·모순·출처 없는 근거를 재시도 대상으로 잡는다', () => {
    const raw = intakeExtraction({
      material: 'NOT_ALLOWED',
      file_ref: 'fil_foreign',
    });
    raw.items[0]!.raw_fields.quantity = '9999개';
    raw.issues.push({
      field: 'quantity',
      type: 'ambiguous',
      line_ref: 'ITEM-1',
      file_ref: 'fil_foreign',
      evidence: null,
    });
    expect(validateExtraction(raw, intakeInput())).toEqual(
      expect.arrayContaining([
        'UNKNOWN_MATERIAL',
        'FILE_REASSIGNMENT',
        'UNKNOWN_FILE',
        'UNSUPPORTED_EVIDENCE',
        'QUANTITY_CONTRADICTION',
      ]),
    );
  });
  it('과거 날짜와 알 수 없는 품목 번호를 차단한다', () => {
    const raw = intakeExtraction({
      line_ref: 'ITEM-99',
      due: { mode: 'DATE', date: '2020-01-01' },
    });
    expect(validateExtraction(raw, intakeInput())).toEqual(
      expect.arrayContaining([
        'UNKNOWN_ITEM',
        'INVALID_DUE',
        'OMITTED_CURRENT_ITEM',
      ]),
    );
  });
  it('파일 미연결 때문에 명확한 재질을 버리거나 요청 후공정 코드를 지우면 재시도한다', () => {
    const input = intakeInput();
    input.items = [];
    input.text = '투명 레진 2개 샌딩';
    const raw = intakeExtraction({
      line_ref: 'NEW-1',
      file_ref: null,
      material: null,
      finishes: { mode: 'specified', codes: [] },
      raw_fields: {
        material: '투명 레진',
        quantity: '2개',
        finishes: '샌딩',
        due: null,
      },
    });
    expect(validateExtraction(raw, input)).toEqual(
      expect.arrayContaining([
        'DROPPED_EXPLICIT_MATERIAL',
        'DROPPED_REQUESTED_FINISH',
      ]),
    );
  });
  it('승인 별칭·재질 이름이 없는 성질 표현으로 재질을 고르면 재시도한다 (250)', () => {
    const input = intakeInput();
    input.text = '부드러운 재질로 3개요';
    const guessed = intakeExtraction({
      material: 'CLEAR',
      quantity: 3,
      raw_fields: {
        material: '부드러운 재질',
        quantity: '3개',
        finishes: null,
        due: null,
      },
    });
    expect(validateExtraction(guessed, input)).toContain(
      'UNAPPROVED_MATERIAL_EXPRESSION',
    );
    input.text = '투명 레진으로 3개요';
    const approved = intakeExtraction({
      material: 'CLEAR',
      quantity: 3,
      raw_fields: {
        material: '투명 레진',
        quantity: '3개',
        finishes: null,
        due: null,
      },
    });
    expect(validateExtraction(approved, input)).not.toContain(
      'UNAPPROVED_MATERIAL_EXPRESSION',
    );
  });
  it('r6 프롬프트는 117 검수에서 나온 규칙을 담는다 (250)', () => {
    expect(intakePrompt).toContain("'말랑한·부드러운·튼튼한'");
    expect(intakePrompt).toContain("'추가 후공정 없이'");
    expect(intakePrompt).toContain("'파일은 내일 올릴게요'");
    expect(intakePrompt).toContain("'빠르게·빨리·급하게'");
    expect(intakePrompt).toContain("'bracket_v3.stl로 회색 2개'");
    expect(intakePrompt).toContain("'1개 이상의 정수'");
    expect(intakePrompt).toContain('빈 NEW 라인을 만들지 않는다');
  });
  it('r7 프롬프트는 추천·성질 요청에 재질 후보를 고르거나 나열하지 않게 한다 (QA #31, S15P31D110-399)', () => {
    expect(intakePrompt).toContain(
      '재질 후보를 고르거나 좁히거나 나열하지 않는다',
    );
    expect(intakePrompt).toContain(
      "'재질별 설명을 보고 재질을 선택해 주세요.'",
    );
    // r6 규칙(추천 요청 = 재질 미선택, 성질 표현으로 추측하지 않음)은 그대로다
    expect(intakePrompt).toContain(
      '추천/알아서 선택 요청은 재질 미선택(missing)이다',
    );
  });
  it('미지원 후공정 요청 코드를 확인 필요로 지우면 재시도한다 (250, NEW-D-T06b)', () => {
    const input = intakeInput();
    input.text = 'Durable로 3개, 표면 연마 추가해 주세요.';
    input.materials.push({
      code: 'DURABLE',
      name: '내마모·연성',
      layerHeightsMm: [0.1],
      allowedFinishCodes: [],
    });
    const line = {
      material: 'DURABLE',
      quantity: 3,
      raw_fields: {
        material: 'Durable',
        quantity: '3개',
        finishes: '표면 연마 추가해 주세요.',
        due: null,
      },
    };
    const unsupported = {
      field: 'finishes' as const,
      type: 'unsupported' as const,
      evidence: '표면 연마',
      line_ref: 'ITEM-1',
      file_ref: 'fil_case',
    };
    // 250 최종 실행의 실제 Qwen 답: 요청 코드를 지우고 확인 필요로 둠
    const dropped = intakeExtraction({
      ...line,
      finishes: { mode: 'needs_confirmation', codes: [] },
    });
    dropped.issues.push(unsupported);
    expect(validateExtraction(dropped, input)).toContain(
      'DROPPED_REQUESTED_FINISH',
    );
    // 요청 코드를 보존하면 통과하고, 샌딩을 유지하는 재질 대안이 선택지로 나온다
    const kept = intakeExtraction({
      ...line,
      finishes: { mode: 'specified', codes: ['SANDING'] },
    });
    kept.issues.push(unsupported);
    expect(validateExtraction(kept, input)).not.toContain(
      'DROPPED_REQUESTED_FINISH',
    );
    const conflict = diagnose(kept, input).conflicts.find(
      (item) => item.field === 'options',
    );
    expect(
      conflict?.choices.map((choice) => choice.fields.materialCode),
    ).toEqual(expect.arrayContaining(['STD_GREY', 'CLEAR']));
    // 모순(도색 + 후공정 없음)은 기존처럼 확인 필요가 맞다
    input.text = '회색 2개, 도색해 주시고 후처리는 하나도 필요 없어요.';
    const contradiction = intakeExtraction({
      material: 'STD_GREY',
      finishes: { mode: 'needs_confirmation', codes: [] },
      raw_fields: {
        material: '회색',
        quantity: '2개',
        finishes: '도색해 주시고 후처리는 하나도 필요 없어요.',
        due: null,
      },
    });
    contradiction.issues.push({ ...unsupported, type: 'conflict' });
    expect(validateExtraction(contradiction, input)).not.toContain(
      'DROPPED_REQUESTED_FINISH',
    );
  });
  it('값도 문제도 없는 빈 NEW 라인은 재시도한다 (250)', () => {
    const input = intakeInput();
    const raw = intakeExtraction();
    const fileRef = raw.items[0]?.file_ref ?? null;
    raw.items.push({
      line_ref: 'NEW-1',
      file_ref: fileRef,
      material: null,
      quantity: null,
      layer_height_mm: null,
      finishes: { mode: 'explicit_none', codes: [] },
      due: { mode: 'UNSPECIFIED', date: null },
      raw_fields: { material: null, quantity: null, finishes: null, due: null },
    });
    expect(validateExtraction(raw, input)).toContain('EMPTY_NEW_LINE');
    raw.issues.push({
      field: 'quantity',
      type: 'missing',
      evidence: '',
      line_ref: 'NEW-1',
      file_ref: fileRef,
    });
    expect(validateExtraction(raw, input)).not.toContain('EMPTY_NEW_LINE');
  });
  it('후공정 모순과 질문의 다른 파일 참조를 차단한다', () => {
    const input = intakeInput();
    input.items.push({
      ...structuredClone(fixtureItem(input.items[0])),
      itemNo: 2,
      fileRef: 'fil_second',
    });
    const raw = intakeExtraction();
    raw.items.push({
      ...structuredClone(fixtureItem(raw.items[0])),
      line_ref: 'ITEM-2',
      file_ref: 'fil_second',
    });
    raw.issues.push({
      field: 'finishes',
      type: 'conflict',
      evidence: null,
      line_ref: 'ITEM-1',
      file_ref: 'fil_case',
    });
    raw.clarification_questions.push({
      fields: ['finishes'],
      line_refs: ['ITEM-1'],
      file_refs: ['fil_second'],
      question: '후공정을 선택해 주세요.',
    });
    expect(validateExtraction(raw, input)).toEqual(
      expect.arrayContaining([
        'FINISH_CONTRADICTION',
        'QUESTION_FILE_MISMATCH',
      ]),
    );
  });
  it('개인정보·연락처·URL·토큰을 입력과 출력에서 같은 방식으로 가린다', () => {
    const masked = maskIntakeLog(
      '이름: 홍길동, a@example.invalid 010-1234-5678 https://private.invalid/token Bearer secret',
    );
    expect(masked).not.toMatch(
      /홍길동|a@example|010-1234|private.invalid|secret/,
    );
  });
  it('과거 요청의 값으로 고객이 직접 수정한 값을 되돌리는 제안을 차단한다', () => {
    const input = intakeInput();
    input.text = '수정한 값 그대로 진행해 주세요';
    input.history = [{ round: 0, questions: [], answer: '투명 레진 2개' }];
    input.items[0]!.current = {
      materialCode: 'STD_GREY',
      quantity: 7,
      finishCodes: [],
      layerHeightMm: null,
    };
    expect(validateExtraction(intakeExtraction(), input)).toEqual(
      expect.arrayContaining([
        'STALE_MATERIAL_OVERRIDE',
        'STALE_QUANTITY_OVERRIDE',
      ]),
    );
  });
  it('스키마 실패만 한 번 재시도하고 각각 기록한다', async () => {
    const complete = jest
      .fn()
      .mockResolvedValueOnce({ rawOutput: '{}', model: 'fake', latencyMs: 1 })
      .mockResolvedValueOnce({
        rawOutput: JSON.stringify(intakeExtraction()),
        model: 'fake',
        latencyMs: 2,
      });
    const service = new AiIntakeService({ complete });
    const result = await service.parseOrderRequest(intakeInput());
    expect(result.manualInputRequired).toBe(false);
    expect(result.attempts.map((attempt) => attempt.schemaValid)).toEqual([
      false,
      true,
    ]);
    expect(complete).toHaveBeenCalledTimes(2);
  });
  it('호출 실패·두 번째 실패는 원 예외의 비밀값을 숨기고 수동 입력을 반환한다', async () => {
    const complete = jest
      .fn()
      .mockRejectedValue(new Error('Bearer PRIVATE_SECRET'));
    const result = await new AiIntakeService({
      complete,
    }).parseOrderRequest(intakeInput());
    expect(result.manualInputRequired).toBe(true);
    expect(result.attempts).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SECRET');
  });
  it('시간 초과·대기열 초과는 다시 부르지 않고 코드를 남긴다 (QA-001)', async () => {
    for (const code of ['MODEL_TIMEOUT', 'MODEL_QUEUE_TIMEOUT']) {
      const complete = jest.fn().mockRejectedValue(new Error(code));
      const result = await new AiIntakeService({
        complete,
      }).parseOrderRequest(intakeInput());
      expect(complete).toHaveBeenCalledTimes(1);
      expect(result.manualInputRequired).toBe(true);
      expect(result.attempts).toEqual([
        expect.objectContaining({
          attemptNo: 1,
          model: 'unavailable',
          schemaValid: false,
          error: code,
        }),
      ]);
    }
  });
  it('서버 오류는 코드를 남기고 오류 문장 없이 한 번 더 부른다', async () => {
    const complete = jest
      .fn()
      .mockRejectedValueOnce(new Error('MODEL_HTTP_FAILED'))
      .mockResolvedValueOnce({
        rawOutput: JSON.stringify(intakeExtraction()),
        model: 'fake',
        latencyMs: 2,
      });
    const result = await new AiIntakeService({
      complete,
    }).parseOrderRequest(intakeInput());
    expect(complete).toHaveBeenCalledTimes(2);
    expect(result.manualInputRequired).toBe(false);
    expect(result.attempts.map((attempt) => attempt.error)).toEqual([
      'MODEL_HTTP_FAILED',
      null,
    ]);
    // 이전 출력이 없으므로 '고쳐서 다시 출력' 오류를 붙이지 않는다
    expect(complete).toHaveBeenNthCalledWith(2, expect.anything(), []);
  });
  it('동시 호출 상한 초과 요청을 버리지 않고 기다린다', async () => {
    const queue = new ModelQueue(1, 1000);
    let release: () => void = () => {};
    const blocker = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: number[] = [];
    const first = queue.run(async () => {
      order.push(1);
      await blocker;
      order.push(2);
    });
    const second = queue.run(() => {
      order.push(3);
      return Promise.resolve();
    });
    await Promise.resolve();
    expect(order).toEqual([1]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual([1, 2, 3]);
  });
  it('충돌하는 변경은 직접 입력으로 복구하고 독립적인 수량만 제안한다', () => {
    const input = intakeInput();
    input.items[0]!.current = {
      materialCode: 'STD_GREY',
      quantity: 1,
      finishCodes: ['PAINTING'],
      layerHeightMm: null,
    };
    const result = toProposal(intakeExtraction(), input);
    expect(result.requiresConfirmation).toBe(true);
    expect(result.proposal.items[0]?.fields).toEqual({ quantity: 2 });
  });
});

describe('해석 재시도 흐름 (특성 시험)', () => {
  it('의미 오류는 오류 목록을 다음 시도에 넘기고, 다음 형식 실패에도 같은 목록을 남긴다', async () => {
    const input = intakeInput();
    const invalid = intakeExtraction({ material: 'NOT_ALLOWED' });
    const errors = validateExtraction(invalid, input);
    expect(errors.length).toBeGreaterThan(0);
    const complete = jest
      .fn()
      .mockResolvedValueOnce({
        rawOutput: JSON.stringify(invalid),
        model: 'fake',
        latencyMs: 7,
      })
      .mockResolvedValueOnce({
        rawOutput: 'not json',
        model: 'fake-2',
        latencyMs: 9,
      });
    const result = await new AiIntakeService({ complete }).parseOrderRequest(
      input,
    );
    expect(complete).toHaveBeenNthCalledWith(1, input, []);
    expect(complete).toHaveBeenNthCalledWith(2, input, errors);
    expect(result.manualInputRequired).toBe(true);
    expect(result.rawOutput).toBe('not json');
    expect(result.attempts).toEqual([
      {
        attemptNo: 1,
        rawOutput: JSON.stringify(invalid),
        model: 'fake',
        latencyMs: 7,
        schemaValid: false,
        error: errors.join(',').slice(0, 255),
      },
      {
        attemptNo: 2,
        rawOutput: 'not json',
        model: 'fake-2',
        latencyMs: 9,
        schemaValid: false,
        error: errors.join(',').slice(0, 255),
      },
    ]);
  });

  it('알 수 없는 실패는 고정 오류를 넘기고, 우리 쪽 오류 코드 뒤에는 빈 목록으로 다시 부른다', async () => {
    const input = intakeInput();
    const unknown = jest
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('MODEL_HTTP_FAILED'));
    const failed = await new AiIntakeService({
      complete: unknown,
    }).parseOrderRequest(input);
    expect(unknown).toHaveBeenNthCalledWith(2, input, [
      'MODEL_OUTPUT_OR_CALL_FAILED',
    ]);
    expect(failed.attempts.map((a) => [a.error, a.model, a.rawOutput])).toEqual(
      [
        ['MODEL_OUTPUT_OR_CALL_FAILED', 'unavailable', ''],
        ['MODEL_HTTP_FAILED', 'unavailable', ''],
      ],
    );
    expect(failed.rawOutput).toBe('');
    for (const attempt of failed.attempts)
      expect(attempt.latencyMs).toEqual(expect.any(Number));
  });
});
