import { modelJobResultSchema } from './model-jobs.schema';

describe('말로 만들기 결과 공개 형식 (계약 7.1)', () => {
  const result = (check: Record<string, unknown>) => ({
    files: [],
    mesh: {
      bboxMm: { x: 40, y: 30, z: 20 },
      volumeMm3: 1000,
      triangleCount: 10,
      isWatertight: true,
      components: 1,
    },
    dfmPreview: { verdict: 'WARN', unmeasured: [], checks: [check] },
    warnings: [],
  });

  it('벽 안내(wallNotice)는 화면이 얇은 벽과 구별하도록 그대로 내보낸다', () => {
    const parsed = modelJobResultSchema.parse(
      result({
        ruleCode: 'MIN_WALL',
        verdict: 'WARN',
        measured: 1.737,
        threshold: 0.6,
        wallNotice: 'EXCLUDED_SHORT',
        source: 'official',
      }),
    );
    expect(parsed.dfmPreview.checks[0]).toEqual({
      ruleCode: 'MIN_WALL',
      verdict: 'WARN',
      measured: 1.737,
      threshold: 0.6,
      wallNotice: 'EXCLUDED_SHORT',
    });
  });

  it('모르는 안내 값은 그 항목만 버리고 결과는 그대로 보인다', () => {
    const parsed = modelJobResultSchema.parse(
      result({ ruleCode: 'MIN_WALL', verdict: 'WARN', wallNotice: 'OTHER' }),
    );
    expect(parsed.dfmPreview.checks[0]).toEqual({
      ruleCode: 'MIN_WALL',
      verdict: 'WARN',
    });
  });
});
