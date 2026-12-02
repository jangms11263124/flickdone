import { MAX_STAGE_ATTEMPTS } from '../gpu-jobs.service';
import {
  DEMO_ATTEMPTS,
  demoSizeMm,
  demoStep,
  demoSummary,
  isDemoResultFile,
  objectParticle,
  passedDfm,
} from './master-mode';

describe('마스터 모드 계산', () => {
  it('이름 끝 받침으로 을 · 를을 고른다', () => {
    expect(objectParticle('자동차')).toBe('를');
    expect(objectParticle('곰 인형')).toBe('을');
    expect(objectParticle('LEGO')).toBe('을(를)');
    expect(demoSummary('자동차', 80)).toBe(
      '자동차를 새로 만들고, 가장 긴 변을 80mm로 맞춰요.',
    );
  });

  it('가장 긴 변을 5~200mm 정수로', () => {
    expect(demoSizeMm({ x: 79.6, y: 20, z: 10 })).toBe(80);
    expect(demoSizeMm({ x: 3, y: 2, z: 1 })).toBe(5);
  });

  it('정한 시간 안에서 GPU → CPU 단계를 차례로 넘기고, 시간이 되면 끝낸다', () => {
    expect(demoStep(0, 60)).toMatchObject({
      status: 'GPU_RUNNING',
      stage: 'GENERATING_IMAGE',
    });
    expect(demoStep(30, 60)).toMatchObject({
      status: 'GPU_RUNNING',
      stage: 'BUILDING_3D',
    });
    expect(demoStep(46, 60)).toMatchObject({
      status: 'CPU_RUNNING',
      stage: 'MAKING_PRINTABLE',
    });
    expect(demoStep(52, 60)).toMatchObject({
      status: 'CPU_RUNNING',
      stage: 'APPLYING_OPERATIONS',
    });
    expect(demoStep(59.9, 60)).toMatchObject({ stage: 'UPLOADING_RESULT' });
    expect(demoStep(60, 60)).toBeNull();
    // 시계가 조금 어긋나 음수여도 첫 단계
    expect(demoStep(-1, 60)?.stage).toBe('GENERATING_IMAGE');
  });

  it('시연 작업은 감시기가 대기열로 되돌리지 않게 시도 상한 이상으로 둔다', () => {
    expect(DEMO_ATTEMPTS).toBeGreaterThanOrEqual(MAX_STAGE_ATTEMPTS);
  });

  it('확정한 시연 결과 파일만 표시로 알아본다', () => {
    expect(
      isDemoResultFile({ uploadKey: 'master-mode-result:model-jobs/a/b.stl' }),
    ).toBe(true);
    expect(isDemoResultFile({ uploadKey: 'model-jobs/a/b/result.stl' })).toBe(
      false,
    );
    expect(isDemoResultFile({ uploadKey: 'master-mode-source:x' })).toBe(false);
  });

  it('시연 결과의 제작 검사는 모두 통과 문구로, 기준값 없이 바꾼다', () => {
    const dfm = passedDfm({
      verdict: 'FAIL' as const,
      complete: true,
      autoQuoteAllowed: false,
      warnRuleCodes: ['OVERHANG' as const],
      reviewReasons: ['DFM_FAIL'],
      checks: [
        {
          ruleCode: 'MIN_WALL' as const,
          verdict: 'FAIL' as const,
          explanation: '벽이 너무 얇아요',
          measured: 0.2,
          threshold: 0.6,
          rawMeasured: '0.2',
          unit: 'MM' as const,
        },
        {
          ruleCode: 'OVERHANG' as const,
          verdict: 'WARN' as const,
          explanation: '기울어진 면이 많아요',
          measured: 0.41,
          threshold: 0.3,
          rawMeasured: '0.41',
          unit: 'RATIO' as const,
          wallNotice: 'EXCLUDED_SHORT' as const,
        },
        {
          ruleCode: 'BUILD_VOLUME' as const,
          verdict: 'PASS' as const,
          explanation: '원본 방향으로 장비 크기 안에 들어가요.',
          measured: null,
          threshold: null,
          rawMeasured: null,
          unit: null,
        },
      ],
    });
    expect(dfm).toMatchObject({
      verdict: 'PASS',
      autoQuoteAllowed: true,
      warnRuleCodes: [],
      reviewReasons: [],
    });
    expect(
      dfm.checks.map((c) => [c.verdict, c.threshold, c.explanation]),
    ).toEqual([
      ['PASS', null, '선택한 재질의 벽 두께 기준을 충족해요.'],
      ['PASS', null, '아래로 기울어진 면의 비율이 기준 이내예요.'],
      ['PASS', null, '원본 방향으로 장비 크기 안에 들어가요.'],
    ]);
    expect(dfm.checks[1]).not.toHaveProperty('wallNotice');
    // 끝까지 재지 못한 결과는 그대로
    const incomplete = { ...dfm, verdict: null, complete: false };
    expect(passedDfm(incomplete)).toBe(incomplete);
  });
});
