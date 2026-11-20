import type { analysisJobs, meshAnalyses, uploadedFiles } from '../db/schema';
import { ANALYZER_VERSION } from './analysis-request';
import { analysisView, type AnalysisState } from './file-analysis';

type Job = typeof analysisJobs.$inferSelect;
type Mesh = typeof meshAnalyses.$inferSelect;

const NOW = Date.parse('2026-10-26T06:00:00Z');

const file = {
  id: 'file-1',
  publicId: 'fil_0000000001',
  kind: 'MODEL',
  format: 'STL',
  storageKey: 'files/a.stl',
  deletedAt: null,
} as typeof uploadedFiles.$inferSelect;

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    status: 'QUEUED',
    failureReason: null,
    attempts: 0,
    reused: false,
    queuedAt: new Date(NOW - 10_000),
    finishedAt: null,
    analyzerVersion: ANALYZER_VERSION,
    ...overrides,
  } as Job;
}

function mesh(overrides: Partial<Mesh> = {}): Mesh {
  return {
    id: 'mesh-1',
    analyzerVersion: ANALYZER_VERSION,
    measuredTarget: 'ORIGINAL',
    repairStatus: 'NOT_NEEDED',
    bboxXMm: '40.5',
    bboxYMm: '20',
    bboxZMm: '30',
    volumeMm3: '9062.125',
    surfaceAreaMm2: '5400.5',
    overhangRatio: '0.412',
    isWatertight: true,
    isManifold: true,
    hasSelfIntersection: false,
    ...overrides,
  } as Mesh;
}

function state(overrides: Partial<AnalysisState> = {}): AnalysisState {
  return {
    file,
    current: null,
    successes: [],
    recentRetries: 0,
    ...overrides,
  };
}

const succeeded = (m: Mesh, id = 'job-ok') => ({
  job: job({ id, status: 'SUCCEEDED' }),
  mesh: m,
});

describe('analysisView', () => {
  it('작업이 없으면(업로드 완료 전) status null, 측정값 없음, 안내 없음', () => {
    expect(analysisView(state(), 'CUSTOMER', NOW)).toEqual({
      status: null,
      attempts: null,
      failureReason: null,
      measuredTarget: null,
      repairStatus: null,
      bboxMm: null,
      volumeMm3: null,
      surfaceAreaMm2: null,
      overhangRatio: null,
      isWatertight: null,
      isManifold: null,
      hasSelfIntersection: null,
      computable: false,
      notice: null,
      canRetry: false,
    });
  });

  it('대기 중: 60초까지는 안내 없음, 넘으면 SLOW', () => {
    const fresh = analysisView(state({ current: job() }), 'CUSTOMER', NOW);
    expect(fresh.status).toBe('QUEUED');
    expect(fresh.notice).toBeNull();
    const slow = analysisView(
      state({
        current: job({ status: 'RUNNING', queuedAt: new Date(NOW - 61_000) }),
      }),
      'GUEST',
      NOW,
    );
    expect(slow.notice?.code).toBe('SLOW');
  });

  it('계산 가능한 결과: 측정값을 숫자로, computable true, 안내 없음', () => {
    const view = analysisView(
      state({
        current: job({ status: 'SUCCEEDED', attempts: 1 }),
        successes: [succeeded(mesh())],
      }),
      'CUSTOMER',
      NOW,
    );
    expect(view).toMatchObject({
      status: 'SUCCEEDED',
      attempts: 1,
      bboxMm: { x: 40.5, y: 20, z: 30 },
      volumeMm3: 9062.125,
      surfaceAreaMm2: 5400.5,
      overhangRatio: 0.412,
      computable: true,
      notice: null,
      canRetry: false,
    });
    expect(view).not.toHaveProperty('reused');
  });

  it('워커가 표면적·오버행 비율을 채우지 않은 결과면 두 값만 null', () => {
    const view = analysisView(
      state({
        current: job({ status: 'SUCCEEDED' }),
        successes: [
          succeeded(mesh({ surfaceAreaMm2: null, overhangRatio: null })),
        ],
      }),
      'STAFF',
      NOW,
    );
    expect(view).toMatchObject({
      volumeMm3: 9062.125,
      surfaceAreaMm2: null,
      overhangRatio: null,
      computable: true,
    });
  });

  it('수리 실패만 있으면 그 측정값(부피 null)을 computable false로 + REPAIR_FAILED', () => {
    const view = analysisView(
      state({
        current: job({ status: 'SUCCEEDED' }),
        successes: [
          succeeded(
            mesh({
              repairStatus: 'FAILED',
              measuredTarget: 'REPAIRED',
              volumeMm3: null,
              overhangRatio: '0.3',
            }),
          ),
        ],
      }),
      'CUSTOMER',
      NOW,
    );
    expect(view).toMatchObject({
      repairStatus: 'FAILED',
      volumeMm3: null,
      surfaceAreaMm2: 5400.5,
      overhangRatio: 0.3,
      bboxMm: { x: 40.5, y: 20, z: 30 },
      computable: false,
      notice: { code: 'REPAIR_FAILED' },
    });
  });

  it('예전 계산 가능 결과가 있으면 새 작업이 실패해도 그 결과를 쓰고 안내·재분석 없음', () => {
    const view = analysisView(
      state({
        current: job({ status: 'FAILED', failureReason: 'WORKER_ERROR' }),
        successes: [
          succeeded(mesh({ repairStatus: 'FAILED', id: 'newer' }), 'j2'),
          succeeded(mesh({ bboxXMm: '1' }), 'j1'),
        ],
      }),
      'CUSTOMER',
      NOW,
    );
    expect(view).toMatchObject({
      status: 'FAILED',
      failureReason: 'WORKER_ERROR',
      bboxMm: { x: 1 },
      computable: true,
      notice: null,
      canRetry: false,
    });
  });

  it('워커 오류·대기 초과 실패: ANALYSIS_FAILED, 하루 3번 전까지 canRetry', () => {
    for (const failureReason of ['WORKER_ERROR', 'QUEUE_TIMEOUT'] as const) {
      const current = job({ status: 'FAILED', failureReason });
      const view = analysisView(state({ current }), 'CUSTOMER', NOW);
      expect(view.notice?.code).toBe('ANALYSIS_FAILED');
      expect(view.canRetry).toBe(true);
      expect(
        analysisView(state({ current, recentRetries: 3 }), 'CUSTOMER', NOW)
          .canRetry,
      ).toBe(false);
    }
  });

  it('시간 · 메모리 상한으로 끝난 복잡한 모델: 재분석 대신 검토 요청 안내, canRetry 없음', () => {
    for (const lastError of ['MODEL_TOO_COMPLEX', 'ANALYZER_MEMORY_LIMIT']) {
      const current = job({
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        lastError,
      });
      const view = analysisView(state({ current }), 'CUSTOMER', NOW);
      expect(view.notice).toEqual({
        code: 'COMPLEX_MODEL',
        message:
          '모델이 복잡하여 운영자 검토가 필요해요. 검토를 요청하면 운영자가 확인해요',
      });
      expect(view.canRetry).toBe(false);
      expect(
        analysisView(state({ current }), 'GUEST', NOW).notice?.message,
      ).toContain('로그인하고 이 파일을 가져온 뒤 검토를 요청하면');
    }
    // 대기 때문에 시작하지 못한 실패는 지금처럼 다시 분석할 수 있다
    const waited = job({
      status: 'FAILED',
      failureReason: 'WORKER_ERROR',
      lastError: 'ANALYSIS_TIME_EXHAUSTED',
    });
    expect(
      analysisView(state({ current: waited }), 'CUSTOMER', NOW),
    ).toMatchObject({ notice: { code: 'ANALYSIS_FAILED' }, canRetry: true });
  });

  it('비회원은 로그인·가져오기 안내가 붙은 문구', () => {
    const current = job({ status: 'FAILED', failureReason: 'WORKER_ERROR' });
    const member = analysisView(state({ current }), 'CUSTOMER', NOW).notice;
    const guest = analysisView(state({ current }), 'GUEST', NOW).notice;
    expect(guest?.message).toContain('로그인하고 이 파일을 가져온 뒤');
    expect(member?.message).not.toContain('로그인');
  });

  it('파싱 실패: PARSE_ERROR 안내, 재분석 불가', () => {
    const view = analysisView(
      state({
        current: job({ status: 'FAILED', failureReason: 'PARSE_ERROR' }),
      }),
      'GUEST',
      NOW,
    );
    expect(view.notice?.code).toBe('PARSE_ERROR');
    expect(view.notice?.message).toContain('20개');
    expect(view.canRetry).toBe(false);
  });

  it('삭제된 파일·원본 키가 없는 파일은 재분석 불가', () => {
    const current = job({ status: 'FAILED', failureReason: 'WORKER_ERROR' });
    for (const changed of [
      { ...file, deletedAt: new Date(NOW) },
      { ...file, storageKey: null },
    ])
      expect(
        analysisView(state({ file: changed, current }), 'CUSTOMER', NOW)
          .canRetry,
      ).toBe(false);
  });

  it('운영자·관리자: reused를 넣고, 고객 재분석 버튼은 없다', () => {
    const view = analysisView(
      state({
        current: job({
          status: 'FAILED',
          failureReason: 'WORKER_ERROR',
          reused: true,
        }),
      }),
      'STAFF',
      NOW,
    );
    expect(view.reused).toBe(true);
    expect(view.canRetry).toBe(false);
  });

  describe('분석기 버전이 바뀐 뒤 옛 결과 (108 v2 전환)', () => {
    const old = { analyzerVersion: 'old-v1' };
    const oldOnly = () =>
      state({
        current: job({ id: 'job-old', status: 'SUCCEEDED', ...old }),
        successes: [
          {
            job: job({ id: 'job-old', status: 'SUCCEEDED', ...old }),
            mesh: mesh(old),
          },
        ],
      });

    it('옛 결과뿐이면 계산하지 않고 다시 분석하라고 안내한다 (하루 3번)', () => {
      expect(analysisView(oldOnly(), 'CUSTOMER', NOW)).toMatchObject({
        computable: false,
        notice: { code: 'ANALYSIS_FAILED' },
        canRetry: true,
      });
      expect(
        analysisView({ ...oldOnly(), recentRetries: 3 }, 'CUSTOMER', NOW)
          .canRetry,
      ).toBe(false);
    });

    it('현재 버전 결과가 있으면 그 결과를 쓰고 재분석은 없다', () => {
      const view = analysisView(
        state({
          current: job({ status: 'SUCCEEDED' }),
          successes: [
            succeeded(mesh({ bboxXMm: '10' })),
            {
              job: job({ id: 'job-old', status: 'SUCCEEDED', ...old }),
              mesh: mesh(old),
            },
          ],
        }),
        'CUSTOMER',
        NOW,
      );
      expect(view).toMatchObject({
        computable: true,
        notice: null,
        canRetry: false,
      });
      expect(view.bboxMm?.x).toBe(10);
    });

    it('현재 버전으로 수리에 실패했으면 다시 분석해도 같으므로 재분석 없음', () => {
      const failed = mesh({ repairStatus: 'FAILED', volumeMm3: null });
      expect(
        analysisView(
          state({
            current: job({ status: 'SUCCEEDED' }),
            successes: [succeeded(failed)],
          }),
          'CUSTOMER',
          NOW,
        ),
      ).toMatchObject({ notice: { code: 'REPAIR_FAILED' }, canRetry: false });
    });

    it('옛 버전에서 수리에 실패했으면 새 분석기로 다시 해 볼 수 있다', () => {
      const failed = mesh({ ...old, repairStatus: 'FAILED', volumeMm3: null });
      const current = job({ id: 'job-old', status: 'SUCCEEDED', ...old });
      expect(
        analysisView(
          state({ current, successes: [{ job: current, mesh: failed }] }),
          'CUSTOMER',
          NOW,
        ),
      ).toMatchObject({ notice: { code: 'ANALYSIS_FAILED' }, canRetry: true });
    });

    it('옛 결과뿐인데 새 작업이 워커 오류로 실패해도 다시 분석할 수 있다', () => {
      const view = analysisView(
        {
          ...oldOnly(),
          current: job({ status: 'FAILED', failureReason: 'WORKER_ERROR' }),
        },
        'CUSTOMER',
        NOW,
      );
      expect(view).toMatchObject({
        computable: false,
        notice: { code: 'ANALYSIS_FAILED' },
        canRetry: true,
      });
    });
  });
});
