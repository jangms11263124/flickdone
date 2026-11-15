// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { fakeBackend, json } from '@/lib/api/test-backend';
import type { ModelJob } from '../api/model-jobs-api';
import { readGenRecord } from '../utils/gen-session';
import {
  interpretation,
  modelJob,
  succeededJob,
} from '../utils/test-model-job';
import { sseBackend } from '@/lib/api/test-sse';
import { useStartGen } from './use-quote-gen';

let job: ModelJob;
beforeEach(() => {
  setAccessToken('token');
  job = modelJob({ status: 'GPU_RUNNING' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('useStartGen (첫 화면 말로 만들기, 4차 QA 4번)', () => {
  it('되살린 작업을 따라가 다 만들면 모양 목록에 붙이고, 이 탭에 적어 둔다', async () => {
    const server = sseBackend({
      'GET /api/v1/model-jobs/mjb_1': () => json(200, job),
      'POST /api/v1/model-jobs/mjb_1/accept': () =>
        json(200, { fileId: 'fil_9' }),
    });
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useStartGen({
        restore: {
          versions: [],
          selected: 0,
          job: { job, text: '고양이', interpretation: interpretation() },
        },
        onAccepted: vi.fn(),
      });
    });
    await waitFor(() => expect(server.open()).toBe(1));
    expect(readGenRecord('new')?.job?.jobId).toBe('mjb_1');

    job = succeededJob();
    await act(async () => server.push('MODEL_JOB_UPDATED'));
    await waitFor(() => expect(result.current.flow.versions).toHaveLength(1));
    expect(renders).toBeLessThan(30);
    expect(readGenRecord('new')).toMatchObject({
      versions: [{ jobId: 'mjb_1', text: '고양이' }],
    });
    expect(readGenRecord('new')?.job).toBeUndefined();

    // 되살린 작업도 해석을 이어받아 한국어 이름으로 등록한다 (QA A-10)
    await act(async () => {
      await result.current.accept.proceed('mjb_1');
    });
    const accept = server.calls.find((c) =>
      c.path.endsWith('/model-jobs/mjb_1/accept'),
    );
    expect(accept?.body).toEqual({ fileName: '아기 고양이 피규어' });
  });

  it('잠깐 못 읽은 작업이 있으면 고객이 바꾸기 전까지 적어 둔 것을 지우지 않는다', () => {
    sessionStorage.setItem(
      'flickdone:model-jobs:new',
      JSON.stringify({
        versions: [{ jobId: 'mjb_1', base: null }],
        selected: 0,
      }),
    );
    renderHook(() =>
      useStartGen({
        restore: { versions: [], selected: 0, incomplete: true },
        onAccepted: vi.fn(),
      }),
    );
    expect(readGenRecord('new')?.versions).toHaveLength(1);
  });

  it('이 모양으로 진행은 모델 칩과 같은 한국어 대상 이름으로 등록한다 (QA A-10)', async () => {
    const calls = fakeBackend({
      'POST /api/v1/model-jobs/mjb_1/accept': () =>
        json(200, { fileId: 'fil_9' }),
    });
    const onAccepted = vi.fn();
    // 새로고침 뒤 이 탭에 적어 둔 모양(해석 포함)을 되살린 경우
    const { result } = renderHook(() =>
      useStartGen({
        restore: {
          versions: [
            {
              job: succeededJob(),
              text: '고양이',
              interpretation: interpretation(),
              base: null,
            },
          ],
          selected: 0,
        },
        onAccepted,
      }),
    );

    await act(async () => {
      await result.current.accept.proceed('mjb_1');
    });
    expect(calls[0]?.body).toEqual({ fileName: '아기 고양이 피규어' });
    // 견적에는 넣지 않는다(견적은 '제작 조건 고르기'에서 만든다)
    expect(calls).toHaveLength(1);
    expect(onAccepted).toHaveBeenCalledWith(
      { fileId: 'fil_9', jobId: 'mjb_1', name: '아기 고양이 피규어' },
      expect.objectContaining({ base: null }),
    );
    // 확정하면 말로 만들기를 비운다
    expect(result.current.flow.versions).toHaveLength(0);
  });

  it('해석을 모르는 모양(되찾은 작업)은 이름 없이 보내 서버가 정하게 한다', async () => {
    const calls = fakeBackend({
      'POST /api/v1/model-jobs/mjb_1/accept': () =>
        json(200, { fileId: 'fil_9' }),
    });
    const { result } = renderHook(() =>
      useStartGen({
        restore: {
          versions: [{ job: succeededJob(), base: null }],
          selected: 0,
        },
        onAccepted: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.accept.proceed('mjb_1');
    });
    expect(calls[0]?.path).toBe('/api/v1/model-jobs/mjb_1/accept');
    expect(calls[0]?.body).toBeUndefined();
  });

  it('고객이 칩 이름을 바꿨으면 그 이름으로 등록한다 (4차 QA 8번)', async () => {
    const calls = fakeBackend({
      'POST /api/v1/model-jobs/mjb_1/accept': () =>
        json(200, { fileId: 'fil_9' }),
    });
    const onAccepted = vi.fn();
    const { result } = renderHook(() =>
      useStartGen({
        restore: {
          versions: [
            {
              job: succeededJob(),
              interpretation: interpretation(),
              base: null,
            },
          ],
          selected: 0,
        },
        customName: '우리 집 고양이',
        onAccepted,
      }),
    );

    await act(async () => {
      await result.current.accept.proceed('mjb_1');
    });
    expect(calls[0]?.body).toEqual({ fileName: '우리 집 고양이' });
    expect(onAccepted.mock.calls[0]?.[0]).toMatchObject({
      name: '우리 집 고양이',
    });
  });
});
