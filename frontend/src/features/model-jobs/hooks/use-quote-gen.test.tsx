// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { json } from '@/lib/api/test-backend';
import type { ModelJob } from '../api/model-jobs-api';
import { readGenRecord } from '../utils/gen-session';
import {
  interpretation,
  modelJob,
  succeededJob,
} from '../utils/test-model-job';
import { sseBackend } from '@/lib/api/test-sse';
import { useQuoteGen } from './use-quote-gen';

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

describe('useQuoteGen', () => {
  it('되살린 작업을 따라가 다 만들면 모양 목록에 붙이고, 이 탭에 적어 둔다', async () => {
    const server = sseBackend({
      'GET /api/v1/model-jobs/mjb_1': () => json(200, job),
    });
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useQuoteGen({
        quoteNo: 'Q-1',
        restore: {
          versions: [],
          selected: 0,
          job: { job, text: '고양이', interpretation: interpretation() },
        },
        onAdded: vi.fn(),
      });
    });
    await waitFor(() => expect(server.open()).toBe(1));
    expect(readGenRecord('Q-1')?.job?.jobId).toBe('mjb_1');

    job = succeededJob();
    await act(async () => server.push('MODEL_JOB_UPDATED'));
    await waitFor(() => expect(result.current.flow.versions).toHaveLength(1));
    expect(renders).toBeLessThan(30);
    expect(readGenRecord('Q-1')).toMatchObject({
      versions: [{ jobId: 'mjb_1', text: '고양이' }],
    });
    expect(readGenRecord('Q-1')?.job).toBeUndefined();
  });

  it('잠깐 못 읽은 작업이 있으면 고객이 바꾸기 전까지 적어 둔 것을 지우지 않는다', () => {
    sessionStorage.setItem(
      'flickdone:model-jobs:Q-1',
      JSON.stringify({
        versions: [{ jobId: 'mjb_1', base: null }],
        selected: 0,
      }),
    );
    renderHook(() =>
      useQuoteGen({
        quoteNo: 'Q-1',
        restore: { versions: [], selected: 0, incomplete: true },
        onAdded: vi.fn(),
      }),
    );
    expect(readGenRecord('Q-1')?.versions).toHaveLength(1);
  });
});
