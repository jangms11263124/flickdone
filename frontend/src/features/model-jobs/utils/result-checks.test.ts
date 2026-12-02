import { describe, expect, it } from 'vitest';
import {
  overhangPercent,
  resultChecks,
  resultMeasurements,
  verdictLine,
} from './result-checks';
import { jobResult } from './test-model-job';

const KEYRING_WARNING =
  '납작한 모양이라 윗부분에 키링 고리를 끼울 수 있는 지름 3mm 구멍을 앞뒤로 뚫었어요.';

describe('resultChecks', () => {
  it('판정 → 자동으로 고친 것 → 조심할 점 → 확인하지 못한 항목 순서 (와이어프레임 GenResult)', () => {
    expect(resultChecks(jobResult())).toEqual([
      { key: 'verdict', tone: 'ok', text: '출력할 수 있는 모양이에요' },
      {
        key: 'fixed-THICKENED',
        tone: 'ok',
        text: '0.6mm보다 얇은 부분을 출력할 수 있게 두껍게 만들었어요.',
      },
      {
        key: 'rule-OVERHANG',
        tone: 'warn',
        text: '받침이 필요한 면이 36%예요 · 후처리 비용이 조금 올라가요',
      },
      {
        key: 'unmeasured',
        tone: 'info',
        text: '일부 항목은 견적 단계에서 다시 확인해요',
        detail: '확인하지 못함 · 가는 돌출부',
      },
    ]);
  });

  it('PASS이고 경고가 없으면 판정 한 줄만, 확인 카드에서 알린 치수 안내는 되풀이하지 않는다', () => {
    const result = jobResult({
      dfmPreview: {
        verdict: 'PASS',
        unmeasured: [],
        checks: [{ ruleCode: 'OVERHANG', verdict: 'PASS', measured: 0.1 }],
      },
      warnings: [
        {
          code: 'DIMENSIONS_APPROXIMATE',
          message: '세부 치수는 정확하지 않아요.',
        },
      ],
    });
    expect(resultChecks(result).map((c) => c.text)).toEqual([
      '출력할 수 있는 모양이에요',
    ]);
  });

  it('떨어진 부분은 조심할 점, 모르는 경고는 안내로 서버 문구 그대로', () => {
    const result = jobResult({
      dfmPreview: { verdict: 'PASS', unmeasured: [], checks: [] },
      warnings: [
        { code: 'MULTIPLE_PARTS', message: '떨어진 부분이 따로 출력돼요.' },
        { code: 'REMESHED', message: '세부가 조금 줄었을 수 있어요.' },
      ],
    });
    expect(resultChecks(result).slice(1)).toEqual([
      {
        key: 'note-MULTIPLE_PARTS',
        tone: 'warn',
        text: '떨어진 부분이 따로 출력돼요.',
      },
      {
        key: 'note-REMESHED',
        tone: 'info',
        text: '세부가 조금 줄었을 수 있어요.',
      },
    ]);
  });

  it('키링 구멍 자리 안내(KEYRING_HOLE)는 서버 문구 그대로 안내 줄로 (S15P31D110-371)', () => {
    const result = jobResult({
      dfmPreview: { verdict: 'PASS', unmeasured: [], checks: [] },
      warnings: [{ code: 'KEYRING_HOLE', message: KEYRING_WARNING }],
    });
    expect(resultChecks(result)).toEqual([
      { key: 'verdict', tone: 'ok', text: '출력할 수 있는 모양이에요' },
      { key: 'note-KEYRING_HOLE', tone: 'info', text: KEYRING_WARNING },
    ]);
  });

  it('속 빈 껍질을 채운 것은 고친 것, 열려야 할 곳이 막힌 것은 조심할 점', () => {
    const result = jobResult({
      dfmPreview: { verdict: 'PASS', unmeasured: [], checks: [] },
      warnings: [
        {
          code: 'HOLLOW_FILLED',
          message:
            '속이 빈 껍질로 만들어진 부분을 채워 속이 찬 모양으로 고쳤어요.',
        },
        {
          code: 'OPENING_NOT_FORMED',
          message:
            '열린 모양을 요청한 부분(아래)이 막힌 모양으로 만들어졌어요.',
        },
      ],
    });
    expect(resultChecks(result).slice(1)).toEqual([
      {
        key: 'fixed-HOLLOW_FILLED',
        tone: 'ok',
        text: '속이 빈 껍질로 만들어진 부분을 채워 속이 찬 모양으로 고쳤어요.',
      },
      {
        key: 'note-OPENING_NOT_FORMED',
        tone: 'warn',
        text: '열린 모양을 요청한 부분(아래)이 막힌 모양으로 만들어졌어요.',
      },
    ]);
  });

  it('벽 안내(EXCLUDED_SHORT)는 얇다고 말하지 않고 안내 줄로, 진짜 얇은 벽은 그대로 경고', () => {
    const notice = jobResult({
      dfmPreview: {
        verdict: 'WARN',
        unmeasured: [],
        checks: [
          {
            ruleCode: 'MIN_WALL',
            verdict: 'WARN',
            measured: 1.737,
            threshold: 0.6,
            wallNotice: 'EXCLUDED_SHORT',
          },
        ],
      },
      warnings: [],
    });
    expect(resultChecks(notice)).toEqual([
      { key: 'verdict', tone: 'ok', text: '출력할 수 있는 모양이에요' },
      {
        key: 'rule-MIN_WALL',
        tone: 'info',
        text: '벽 두께는 기준을 충족해요 · 뾰족한 끝이나 접힌 모서리는 조금 둥글게 나올 수 있어요',
      },
    ]);
    // 0.6mm는 넘지만 0.65mm 아래인 안내도 안내다(75번 보관 결과 4건)
    const nearLine = jobResult({
      dfmPreview: {
        verdict: 'WARN',
        unmeasured: [],
        checks: [
          {
            ruleCode: 'MIN_WALL',
            verdict: 'WARN',
            measured: 0.62,
            threshold: 0.6,
            wallNotice: 'EXCLUDED_SHORT',
          },
        ],
      },
      warnings: [],
    });
    expect(resultChecks(nearLine)[1].tone).toBe('info');
    const thin = jobResult({
      dfmPreview: {
        verdict: 'WARN',
        unmeasured: [],
        checks: [{ ruleCode: 'MIN_WALL', verdict: 'WARN', measured: 0.45 }],
      },
      warnings: [],
    });
    expect(resultChecks(thin)[1]).toEqual({
      key: 'rule-MIN_WALL',
      tone: 'warn',
      text: '얇은 부분이 있어요 · 가장 얇은 곳 0.45mm',
    });
  });

  it('벽 두께를 재지 못하면 출력할 수 있다고 미리 말하지 않는다', () => {
    const result = jobResult({
      dfmPreview: {
        verdict: 'PASS',
        unmeasured: ['MIN_WALL'],
        checks: [{ ruleCode: 'MIN_WALL', verdict: 'UNMEASURED' }],
      },
      warnings: [],
    });
    expect(resultChecks(result)[0]).toEqual({
      key: 'verdict',
      tone: 'info',
      text: '출력할 수 있는지는 견적 단계에서 확인해요',
    });
    expect(verdictLine(result)).toBe(
      '출력할 수 있는지는 견적 단계에서 확인해요',
    );
    // 미세 피처만 못 재면 지금처럼 출력할 수 있다고 말하고 아래 줄에 확인하지 못함을 둔다
    expect(verdictLine(jobResult())).toBe('출력할 수 있는 모양이에요');
  });

  it('WARN 규칙마다 고객 문구, 측정값이 없으면 숫자 없이', () => {
    const result = jobResult({
      dfmPreview: {
        verdict: 'WARN',
        unmeasured: [],
        checks: [
          { ruleCode: 'MIN_WALL', verdict: 'WARN', measured: 0.45 },
          { ruleCode: 'MIN_FEATURE', verdict: 'WARN' },
          { ruleCode: 'OVERHANG', verdict: 'WARN', measured: 'big' },
          { ruleCode: 'ENCLOSED_CAVITY', verdict: 'WARN' },
        ],
      },
      warnings: [],
    });
    expect(
      resultChecks(result)
        .slice(1)
        .map((c) => c.text),
    ).toEqual([
      '얇은 부분이 있어요 · 가장 얇은 곳 0.45mm',
      '아주 가는 부분이 있어요',
      '받침이 필요한 면이 많아요 · 후처리 비용이 조금 올라가요',
      '막힌 내부 공간 · 견적 단계에서 다시 확인해요',
    ]);
  });

  it('규칙별 UNMEASURED만 와도 확인하지 못한 항목으로 모은다', () => {
    const result = jobResult({
      dfmPreview: {
        verdict: 'PASS',
        unmeasured: [],
        checks: [
          { ruleCode: 'MIN_WALL', verdict: 'UNMEASURED' },
          { ruleCode: 'MIN_FEATURE', verdict: 'UNMEASURED' },
        ],
      },
      warnings: [],
    });
    expect(resultChecks(result).at(-1)?.detail).toBe(
      '확인하지 못함 · 최소 벽 두께 · 가는 돌출부',
    );
  });

  it('전체 판정 FAIL이 와도 출력할 수 있다고 말하지 않는다', () => {
    const result = jobResult({
      dfmPreview: { verdict: 'FAIL', unmeasured: [], checks: [] },
      warnings: [],
    });
    expect(resultChecks(result)[0]).toMatchObject({ tone: 'warn' });
    expect(verdictLine(result)).toBe('견적 단계에서 다시 확인해요');
    expect(verdictLine(jobResult())).toBe('출력할 수 있는 모양이에요');
  });
});

describe('resultMeasurements', () => {
  it('크기 · 부피 · 받침 필요 면 (표면적은 결과에 없어 뺀다)', () => {
    expect(resultMeasurements(jobResult())).toEqual([
      { term: '크기 (mm)', value: '26.1 × 22.4 × 40.0' },
      { term: '부피', value: '9.1 cm³' },
      { term: '받침 필요 면', value: '36%' },
    ]);
  });

  it('inch로 보면 크기 · 부피를 inch · in³로 바꾼다 (3차 QA 5번)', () => {
    expect(resultMeasurements(jobResult(), 'INCH')).toEqual([
      { term: '크기 (inch)', value: '1.03 × 0.88 × 1.57' },
      { term: '부피', value: expect.stringMatching(/^\d+\.\d{2} in³$/) },
      { term: '받침 필요 면', value: '36%' },
    ]);
  });

  it('받침 비율을 재지 못했으면 그 칸을 뺀다', () => {
    const result = jobResult({
      dfmPreview: { verdict: 'PASS', unmeasured: ['OVERHANG'], checks: [] },
    });
    expect(overhangPercent(result)).toBeNull();
    expect(resultMeasurements(result).map((m) => m.term)).toEqual([
      '크기 (mm)',
      '부피',
    ]);
  });
});
