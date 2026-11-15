// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import type { ModelJob } from '../api/model-jobs-api';
import {
  genRecord,
  markStartReload,
  readGenRecord,
  readStartReload,
  restoreGen,
  writeGenRecord,
  type GenRecord,
} from './gen-session';
import { interpretation, modelJob, succeededJob } from './test-model-job';

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const notFound = () => new ApiError(404, 'NOT_FOUND', 'NOT_FOUND');

describe('genRecord · readGenRecord · writeGenRecord', () => {
  it('다 만든 모양과 따라가는 작업을 견적별로 적고 읽는다. 모양 목록에 든 작업은 다시 적지 않는다', () => {
    const first = { job: succeededJob(), text: '고양이', base: null };
    const record = genRecord([first], 0, { jobId: 'mjb_1', text: '고양이' });
    expect(record).toEqual({
      versions: [
        {
          jobId: 'mjb_1',
          text: '고양이',
          interpretation: undefined,
          base: null,
        },
      ],
      job: undefined,
      selected: 0,
    });
    writeGenRecord('Q-1', record);
    expect(readGenRecord('Q-1')).toEqual(JSON.parse(JSON.stringify(record)));
    expect(readGenRecord('Q-2')).toBeNull();
  });

  it('아무것도 없으면 지운다', () => {
    writeGenRecord('Q-1', {
      versions: [],
      selected: 0,
      job: { jobId: 'mjb_1' },
    });
    writeGenRecord('Q-1', genRecord([], 0));
    expect(readGenRecord('Q-1')).toBeNull();
  });

  it('모르는 형식이나 저장소를 못 쓰면 없는 것으로 본다', () => {
    sessionStorage.setItem(
      'flickdone:model-jobs:Q-1',
      '{"versions":[{"x":1}]}',
    );
    expect(readGenRecord('Q-1')).toBeNull();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readGenRecord('Q-1')).toBeNull();
    expect(() => writeGenRecord('Q-1', null)).not.toThrow();
  });
});

describe('restoreGen', () => {
  it('작업을 다시 읽어 모양 목록과 따라가던 작업을 되살리고, 못 읽은 모양은 빼서 바탕 순서를 고친다', async () => {
    const jobs: Record<string, ModelJob> = {
      mjb_1: succeededJob({ jobId: 'mjb_1' }),
      mjb_3: succeededJob({ jobId: 'mjb_3', kind: 'SHAPE_EDIT' }),
      mjb_4: modelJob({ jobId: 'mjb_4', status: 'GPU_RUNNING' }),
    };
    const record: GenRecord = {
      versions: [
        {
          jobId: 'mjb_1',
          text: '고양이',
          interpretation: interpretation(),
          base: null,
        },
        { jobId: 'mjb_2', text: '꼬리', base: 0 },
        { jobId: 'mjb_3', text: '귀 크게', parts: ['귀', '크게'], base: 1 },
      ],
      job: { jobId: 'mjb_4', text: '고리', parts: ['고리'], base: 2 },
      selected: 2,
    };
    const restored = await restoreGen(record, async (id) => {
      const job = jobs[id];
      if (!job) throw notFound();
      return job;
    });
    expect(restored.versions.map((v) => [v.job.jobId, v.base])).toEqual([
      ['mjb_1', null],
      // 바탕(mjb_2)을 못 읽어 바탕 없이 둔다
      ['mjb_3', null],
    ]);
    // 덧붙여 보낸 글은 나눈 그대로 되살려 말풍선을 나눠 보인다
    expect(restored.versions[1]?.parts).toEqual(['귀', '크게']);
    expect(restored.selected).toBe(1);
    expect(restored.job).toMatchObject({
      job: { jobId: 'mjb_4' },
      text: '고리',
      parts: ['고리'],
      base: 1,
    });
  });

  it('따라가던 작업을 못 읽으면 작업 없이, 고른 모양이 없으면 마지막 모양을 고른다', async () => {
    const restored = await restoreGen(
      {
        versions: [{ jobId: 'mjb_1', base: null }],
        job: { jobId: 'mjb_9' },
        selected: 5,
      },
      async (id) => {
        if (id === 'mjb_1') return succeededJob();
        throw notFound();
      },
    );
    expect(restored.versions).toHaveLength(1);
    expect(restored.selected).toBe(0);
    expect(restored.job).toBeUndefined();
  });

  it('잠깐 못 읽은 작업(연결 끊김)이 있으면 incomplete로 알린다. 없어진 작업은 알리지 않는다', async () => {
    const record: GenRecord = {
      versions: [{ jobId: 'mjb_1', base: null }],
      selected: 0,
    };
    const offline = await restoreGen(record, async () => {
      throw new ApiError(0, 'NETWORK_ERROR', 'offline');
    });
    expect(offline).toMatchObject({ versions: [], incomplete: true });
    const missing = await restoreGen(record, async () => {
      throw notFound();
    });
    expect(missing.incomplete).toBeUndefined();
  });
});

describe('markStartReload · readStartReload (4차 QA 4번 리뷰)', () => {
  const T = 1_700_000_000_000;
  it('떠난 뒤 15초 안에 다시 열면 새로고침으로 보고, 표시가 없거나 늦으면 아니다', () => {
    expect(readStartReload(T + 1_000)).toBe(false);
    markStartReload(T + 0);
    expect(readStartReload(T + 16_000)).toBe(false);
  });

  it('표시는 한 번만 쓴다: 다시 그리는 사이(2초)만 같게 답하고, 그 뒤 앱 안에서 돌아오면 15초 안이어도 처음부터', () => {
    markStartReload(T + 0);
    expect(readStartReload(T + 1_000)).toBe(true);
    // 개발 모드 StrictMode · FreshOnReturn 다시 그리기
    expect(readStartReload(T + 1_500)).toBe(true);
    // 다른 화면에 갔다가 돌아옴 (pagehide 없음)
    expect(readStartReload(T + 5_000)).toBe(false);
    // 다시 새로고침하면 새로 정한다
    markStartReload(T + 6_000);
    expect(readStartReload(T + 6_500)).toBe(true);
  });
});
