import {
  checkCavity,
  checkMinFeature,
  checkMinWall,
  checkOverhang,
  checkResult,
  checkUnmeasuredFeature,
  checkVerifiedFeatureAbsence,
} from '../dfm/dfm-rules';
import Decimal from 'decimal.js';
import {
  allReasonTexts,
  allowedAdvice,
  reasonCode,
  renderExplanation,
} from './dfm-explanation.catalog';
import {
  DfmExplanationService,
  canApplyDfmExplanation,
} from './dfm-explanation.service';
import {
  DfmExplanationError,
  explanationFactsFromChecks,
  explanationInputSchema,
  type ExplanationInput,
  type ExplanationFact,
  type ExplanationRequest,
} from './dfm-explanation.types';
import { explanationSnapshotHash } from './dfm-explanation.validation';

function exampleInput(): ExplanationInput {
  return {
    context: {
      quoteRevisionId: '11111111-1111-4111-8111-111111111111',
      quoteRevisionItemId: '22222222-2222-4222-8222-222222222222',
      meshAnalysisId: '33333333-3333-4333-8333-333333333333',
      materialCode: 'STD_GREY',
      policyVersion: 'policy-v1',
    },
    checks: [
      {
        ruleCode: 'MIN_WALL',
        verdict: 'WARN',
        measured: '0.5',
        threshold: '0.6',
        unit: 'MM',
        defaultExplanation: '기존 기본 문구를 유지합니다.',
      },
    ],
  };
}
function exampleAnswer(request: ExplanationRequest) {
  return {
    requestId: request.requestId,
    snapshotHash: request.snapshotHash,
    checks: request.checks.map((fact) => ({
      ruleCode: fact.ruleCode,
      verdict: fact.verdict,
      measured: fact.measured,
      threshold: fact.threshold,
      unit: fact.unit,
      reasonCode: reasonCode(fact),
      adviceCodes: [allowedAdvice(fact)[0]],
    })),
  };
}
function firstFact(input: ExplanationInput): ExplanationFact {
  const fact = input.checks[0];
  if (!fact) throw new Error('test fact missing');
  return fact;
}
function fakeProvider() {
  return {
    complete: jest.fn(
      async (request: ExplanationRequest, signal: AbortSignal) => {
        if (signal.aborted) throw new Error('aborted');
        return await Promise.resolve({
          rawOutput: JSON.stringify(exampleAnswer(request)),
          model: 'test-model',
          latencyMs: 1,
        });
      },
    ),
  };
}

describe('113 DFM explanation core', () => {
  it('rejects a result whose facts were modified after validation', async () => {
    const input = exampleInput();
    const result = await new DfmExplanationService(fakeProvider()).start(input)
      .completion;
    firstFact(result).measured = '0.4';
    expect(canApplyDfmExplanation(result, input, result.requestId)).toBe(false);
  });
  it('retains a PASS default when the same item also contains a WARN', async () => {
    const input = exampleInput();
    input.checks.push({
      ruleCode: 'ENCLOSED_CAVITY',
      verdict: 'PASS',
      measured: '0',
      threshold: '0',
      unit: 'BOOLEAN',
      defaultExplanation: '기존 공동 PASS 문구',
    });
    const provider = fakeProvider();
    const result = await new DfmExplanationService(provider).start(input)
      .completion;
    expect(provider.complete.mock.calls[0]?.[0].checks).toHaveLength(1);
    expect(result.checks[1]).toMatchObject({
      explanation: '기존 공동 PASS 문구',
      explanationSource: 'DEFAULT',
    });
  });

  it('preserves subnormal numeric text without formatting it as zero', async () => {
    const input = exampleInput();
    firstFact(input).measured = '1e-323';
    const result = await new DfmExplanationService(fakeProvider()).start(input)
      .completion;
    expect(result.checks[0]?.explanation).toContain('1e-323mm');
  });

  it('does not recommend material changes as a way around the global wall FAIL', () => {
    const input = exampleInput();
    const fact = firstFact(input);
    fact.verdict = 'FAIL';
    fact.measured = '0.3';
    fact.threshold = '0.4';
    expect(allowedAdvice(fact)).not.toContain('REVIEW_MATERIAL');
  });
  it('returns defaults immediately, then applies only validated advice', async () => {
    const provider = fakeProvider();
    const input = exampleInput();
    const { initial, completion } = new DfmExplanationService(provider).start(
      input,
    );
    expect(initial.checks[0]?.explanation).toBe(
      input.checks[0]?.defaultExplanation,
    );
    expect(initial.outcome).toBe('PENDING');
    expect(provider.complete).not.toHaveBeenCalled();
    const done = await completion;
    expect(done.outcome).toBe('AI');
    expect(done.checks[0]).toMatchObject({
      measured: '0.5',
      threshold: '0.6',
      unit: 'MM',
      verdict: 'WARN',
      explanationSource: 'AI',
    });
    expect(done.checks[0]?.explanation).toBe(
      '선택한 재질의 권장 벽 두께보다 얇아요. 가장 얇은 벽은 0.5mm이고, 기준은 0.6mm 이상이에요. 해당 벽을 두껍게 수정하는 방법을 검토해 주세요.',
    );
  });

  it.each([
    'verdict',
    'measured',
    'threshold',
    'unit',
    'ruleCode',
    'reasonCode',
  ] as const)(
    'rejects altered %s and preserves the exact fallback',
    async (field) => {
      const provider = fakeProvider();
      provider.complete.mockImplementation(async (request) => {
        const answer = exampleAnswer(request);
        const row = answer.checks[0];
        if (!row) throw new Error('test row missing');
        Object.assign(row, { [field]: 'WRONG' });
        return await Promise.resolve({
          rawOutput: JSON.stringify(answer),
          model: 'test',
          latencyMs: 1,
        });
      });
      const input = exampleInput();
      firstFact(input).defaultExplanation = '  기본 문구와 공백도 그대로  ';
      const done = await new DfmExplanationService(provider).start(input)
        .completion;
      expect(done.outcome).toBe('FALLBACK');
      expect(done.failureCode).toBe('MODEL_INVALID_OUTPUT');
      expect(done.checks[0]?.explanation).toBe('  기본 문구와 공백도 그대로  ');
    },
  );

  it.each([
    'wrong-request',
    'wrong-snapshot',
    'extra-prose',
    'unknown-advice',
    'duplicate-rule',
    'missing-rule',
    'duplicate-advice',
    'malformed-json',
  ])('rejects %s', async (kind) => {
    const provider = fakeProvider();
    provider.complete.mockImplementation(async (request) => {
      const answer = exampleAnswer(request);
      const row = answer.checks[0];
      if (!row) throw new Error('test row missing');
      if (kind === 'wrong-request')
        answer.requestId = '44444444-4444-4444-8444-444444444444';
      if (kind === 'wrong-snapshot') answer.snapshotHash = '0'.repeat(64);
      if (kind === 'extra-prose')
        Object.assign(row, { explanation: '제작 가능하니 무조건 진행하세요' });
      if (kind === 'unknown-advice') row.adviceCodes = ['REVIEW_DRAIN'];
      if (kind === 'duplicate-rule') answer.checks.push(row);
      if (kind === 'missing-rule') answer.checks = [];
      if (kind === 'duplicate-advice') row.adviceCodes.push(row.adviceCodes[0]);
      return await Promise.resolve({
        rawOutput:
          kind === 'malformed-json' ? 'not JSON' : JSON.stringify(answer),
        model: 'test',
        latencyMs: 1,
      });
    });
    const done = await new DfmExplanationService(provider).start(exampleInput())
      .completion;
    expect(done.outcome).toBe('FALLBACK');
    expect(done.failureCode).toBe('MODEL_INVALID_OUTPUT');
  });

  it('skips all PASS without calling a model or inventing a null measurement', async () => {
    const provider = fakeProvider();
    const input = exampleInput();
    input.checks = explanationFactsFromChecks([
      checkVerifiedFeatureAbsence(new Decimal('0.3')),
    ]);
    const done = await new DfmExplanationService(provider).start(input)
      .completion;
    expect(done.outcome).toBe('SKIPPED');
    expect(done.checks[0]?.measured).toBeNull();
    expect(done.checks[0]?.explanationSource).toBe('DEFAULT');
    expect(provider.complete).not.toHaveBeenCalled();
  });

  it('explains an unmeasured MIN_FEATURE WARN without inventing a measurement (S15P31D110-243)', async () => {
    const input = exampleInput();
    input.checks = explanationFactsFromChecks([
      checkUnmeasuredFeature(new Decimal('0.3')),
    ]);
    const done = await new DfmExplanationService(fakeProvider()).start(input)
      .completion;
    expect(done.outcome).toBe('AI');
    expect(done.checks[0]).toMatchObject({
      ruleCode: 'MIN_FEATURE',
      verdict: 'WARN',
      measured: null,
      threshold: '0.3',
    });
    // 측정 뒤 WARN 문장('작은 돌출부가…')으로 바뀌지 않고 못 쟀다는 안내가 최종 설명에 남는다
    expect(done.checks[0]?.explanation).toMatch(
      /^돌출부 두께는 자동 검사 범위 밖이라 확인하지 못했어요\. 가는 핀이나 얇은 보강대가 있으면 출력 중 부러지거나 뭉개질 수 있어요\./,
    );
    expect(done.checks[0]?.explanation).not.toContain('가장 가는 돌출부는');
  });

  it('does not share mutable input or initial output with the pending model job', async () => {
    const input = exampleInput();
    const provider = fakeProvider();
    const job = new DfmExplanationService(provider).start(input);
    firstFact(input).measured = '99';
    firstFact(job.initial).measured = '88';
    job.initial.context.materialCode = 'CLEAR';
    const done = await job.completion;
    expect(done.checks[0]?.measured).toBe('0.5');
    expect(done.context.materialCode).toBe('STD_GREY');
  });

  it('times out even if a provider ignores abort, and preserves fallback', async () => {
    jest.useFakeTimers();
    try {
      const provider = fakeProvider();
      provider.complete.mockImplementation(() => new Promise(() => undefined));
      const job = new DfmExplanationService(provider, 25).start(exampleInput());
      await jest.advanceTimersByTimeAsync(25);
      const done = await job.completion;
      expect(done.failureCode).toBe('MODEL_TIMEOUT');
      expect(provider.complete.mock.calls[0]?.[1].aborted).toBe(true);
      expect(done.checks[0]?.explanationSource).toBe('DEFAULT');
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps defaults on provider failures without returning private error text', async () => {
    const provider = fakeProvider();
    provider.complete.mockRejectedValue(new Error('private upstream detail'));
    const done = await new DfmExplanationService(provider).start(exampleInput())
      .completion;
    expect(done.failureCode).toBe('MODEL_ERROR');
    expect(JSON.stringify(done)).not.toContain('private upstream detail');
    provider.complete.mockRejectedValue(
      new DfmExplanationError('MODEL_DISABLED'),
    );
    expect(
      (
        await new DfmExplanationService(provider).start(exampleInput())
          .completion
      ).failureCode,
    ).toBe('MODEL_DISABLED');
  });

  it('preserves raw precision and handles zero without converting it to missing', async () => {
    const provider = fakeProvider();
    const input = exampleInput();
    input.checks = explanationFactsFromChecks([
      checkMinWall(
        new Decimal('0.29999999999999999999'),
        new Decimal('0.4'),
        new Decimal('0.6'),
      ),
    ]);
    const done = await new DfmExplanationService(provider).start(input)
      .completion;
    expect(done.checks[0]?.measured).toBe('0.29999999999999999999');
    firstFact(input).measured = '0';
    expect(
      (await new DfmExplanationService(provider).start(input).completion)
        .checks[0]?.explanation,
    ).toContain('가장 얇은 벽은 0mm이고');
  });

  it('writes customer sentences in the same tone as the defaults, without verdict codes', () => {
    const facts = explanationFactsFromChecks([
      checkMinWall(new Decimal('0.3'), new Decimal('0.4'), new Decimal('0.6')),
      checkMinFeature(new Decimal('0.2'), new Decimal('0.3')),
      checkOverhang(new Decimal('0.42'), new Decimal('0.3')),
      checkCavity(true),
      checkResult('MESH_ERROR', 'WARN', '기본'),
      checkResult('BUILD_VOLUME', 'FAIL', '기본'),
    ]);
    const sentences = facts.map((fact) =>
      renderExplanation(fact, allowedAdvice(fact).slice(0, 1)),
    );
    expect(sentences).toEqual([
      '제작 공정의 최소 벽 두께 기준보다 얇아요. 가장 얇은 벽은 0.3mm이고, 기준은 0.4mm 이상이에요. 해당 벽을 두껍게 수정하는 방법을 검토해 주세요.',
      '작은 돌출부가 출력 중 부러지거나 뭉개질 수 있어요. 가장 가는 돌출부는 0.2mm이고, 기준은 0.3mm 이상이에요. 작은 돌출부를 굵게 수정하는 방법을 검토해 주세요.',
      '아래로 기울어진 면이 많아 서포트 자국이 남고 후처리가 늘 수 있어요. 아래로 기울어진 면은 전체 표면의 42%이고, 기준은 30% 이하예요. 서포트와 표면 후처리 방법을 운영자와 확인해 주세요.',
      '배출구 없는 내부 공간에 레진이 갇힐 수 있어요. 배출구 추가 여부와 위치를 운영자와 검토해 주세요.',
      '원본 파일의 오류를 자동으로 고쳐서, 고친 형상을 확인해야 해요. 고친 형상과 출력 파일을 확인해 주세요.',
      '반듯하게 눕히거나 세워 검사한 6가지 방향 모두 장비의 출력 공간보다 커요. 분할 출력 등 가능한 방법을 운영자와 검토해 주세요.',
    ]);
    for (const sentence of sentences) {
      expect(sentence).not.toMatch(/PASS|WARN|FAIL|Boolean|판정:/);
      expect(sentence).not.toMatch(/습니다/);
    }
  });

  it('keeps rule names out of customer sentences (QA #38, S15P31D110-387)', () => {
    for (const reason of allReasonTexts())
      expect(reason).not.toMatch(
        /오버행|밀폐 공동|미세 피처|메시|축 정렬|규칙|리브|수리된/,
      );
  });

  it('writes the overhang ratio as a percent rounded away from the verdict boundary', () => {
    const [over, under, exact] = explanationFactsFromChecks([
      checkOverhang(new Decimal('0.37275550430040305'), new Decimal('0.3')),
      checkOverhang(new Decimal('0.29999'), new Decimal('0.3')),
      checkOverhang(new Decimal('0.30001'), new Decimal('0.3')),
    ]);
    const overText = renderExplanation(over!, []); // NOSONAR: noUncheckedIndexedAccess라 단언을 지우면 tsc 오류(TS2345)
    expect(overText).toContain(
      '아래로 기울어진 면은 전체 표면의 약 37.3%이고, 기준은 30% 이하예요.',
    );
    // 기준 이내(PASS)는 내림, 기준 초과(WARN)는 올림이라 반올림으로 판정이 뒤집혀 보이지 않는다
    expect(renderExplanation(under!, [])).toContain('약 29.9%이고'); // NOSONAR: noUncheckedIndexedAccess라 단언을 지우면 tsc 오류(TS2345)
    expect(renderExplanation(exact!, [])).toContain('약 30.1%이고'); // NOSONAR: noUncheckedIndexedAccess라 단언을 지우면 tsc 오류(TS2345)
    expect(renderExplanation(over!, [])).not.toContain('0.3727'); // NOSONAR: noUncheckedIndexedAccess라 단언을 지우면 tsc 오류(TS2345)
  });

  it('does not claim more than the evaluator checked (only axis-aligned orientations, only the policy thresholds)', () => {
    // 220×10×10mm는 6방향 검사에서 FAIL이지만 30° 회전하면 200×125 판에 들어간다 (MR !152 리뷰)
    for (const reason of allReasonTexts())
      expect(reason).not.toMatch(
        /어느 방향|어떤 방향|항상|절대|반드시|무조건|버틸 수/,
      );
    const build = explanationFactsFromChecks([
      checkResult('BUILD_VOLUME', 'FAIL', '기본'),
      checkResult('BUILD_VOLUME', 'WARN', '기본'),
    ]);
    expect(renderExplanation(build[0]!, [])).toContain('검사한 6가지 방향'); // NOSONAR: noUncheckedIndexedAccess라 단언을 지우면 tsc 오류(TS2345)
    expect(renderExplanation(build[1]!, [])).toContain('원본 방향'); // NOSONAR: noUncheckedIndexedAccess라 단언을 지우면 tsc 오류(TS2345)
  });

  it.each([
    'quoteRevisionId',
    'quoteRevisionItemId',
    'meshAnalysisId',
    'materialCode',
    'policyVersion',
  ] as const)('prevents applying a result after %s changes', async (field) => {
    const input = exampleInput();
    const done = await new DfmExplanationService(fakeProvider()).start(input)
      .completion;
    expect(canApplyDfmExplanation(done, input, done.requestId)).toBe(true);
    const current = structuredClone(input);
    current.context[field] = field.endsWith('Id')
      ? '44444444-4444-4444-8444-444444444444'
      : 'OTHER';
    expect(canApplyDfmExplanation(done, current, done.requestId)).toBe(false);
  });

  it('guards changed facts and newer request generations', async () => {
    const input = exampleInput();
    const done = await new DfmExplanationService(fakeProvider()).start(input)
      .completion;
    expect(canApplyDfmExplanation(done, input, 'new-request')).toBe(false);
    firstFact(input).measured = '0.4';
    expect(canApplyDfmExplanation(done, input, done.requestId)).toBe(false);
  });

  it.each(['NaN', 'Infinity', '-1', '', 'not-number'])(
    'rejects invalid authoritative number %s before model invocation',
    (value) => {
      const input = exampleInput();
      firstFact(input).measured = value;
      const provider = fakeProvider();
      expect(() => new DfmExplanationService(provider).start(input)).toThrow();
      expect(provider.complete).not.toHaveBeenCalled();
    },
  );

  it('rejects contradictory authoritative verdicts and duplicate rules', () => {
    const input = exampleInput();
    firstFact(input).measured = '1';
    expect(explanationInputSchema.safeParse(input).success).toBe(false);
    const duplicate = exampleInput();
    duplicate.checks.push(firstFact(duplicate));
    expect(explanationInputSchema.safeParse(duplicate).success).toBe(false);
  });

  it('supports independent rules in one item and stable hashing regardless of object key order', async () => {
    const input = exampleInput();
    input.checks.push({
      ruleCode: 'ENCLOSED_CAVITY',
      verdict: 'WARN',
      measured: '1',
      threshold: '0',
      unit: 'BOOLEAN',
      defaultExplanation: '공동 기본 문구',
    });
    const done = await new DfmExplanationService(fakeProvider()).start(input)
      .completion;
    expect(done.checks.map((row) => row.ruleCode)).toEqual([
      'MIN_WALL',
      'ENCLOSED_CAVITY',
    ]);
    expect(done.checks[1]?.explanation).toContain('배출구');
    expect(explanationSnapshotHash(input)).toBe(
      explanationSnapshotHash({
        ...input,
        checks: [...input.checks].reverse(),
      }),
    );
  });

  it.each([
    {
      ruleCode: 'BUILD_VOLUME',
      verdict: 'WARN',
      measured: null,
      threshold: null,
      unit: null,
    },
    {
      ruleCode: 'BUILD_VOLUME',
      verdict: 'FAIL',
      measured: null,
      threshold: null,
      unit: null,
    },
    {
      ruleCode: 'MESH_ERROR',
      verdict: 'WARN',
      measured: null,
      threshold: null,
      unit: null,
    },
    {
      ruleCode: 'MESH_ERROR',
      verdict: 'FAIL',
      measured: null,
      threshold: null,
      unit: null,
    },
    {
      ruleCode: 'OVERHANG',
      verdict: 'WARN',
      measured: '0.411',
      threshold: '0.3',
      unit: 'RATIO',
    },
    {
      ruleCode: 'MIN_FEATURE',
      verdict: 'WARN',
      measured: '0.2',
      threshold: '0.3',
      unit: 'MM',
    },
  ] satisfies Omit<ExplanationFact, 'defaultExplanation'>[])(
    'renders $ruleCode $verdict without changing facts',
    async (fact) => {
      const input = exampleInput();
      input.checks = [{ ...fact, defaultExplanation: '기본문구' }];
      const done = await new DfmExplanationService(fakeProvider()).start(input)
        .completion;
      expect(done.outcome).toBe('AI');
      expect(done.checks[0]).toMatchObject(fact);
    },
  );
});
