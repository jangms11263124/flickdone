// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ModelVersion } from '../utils/model-versions';
import { succeededJob } from '../utils/test-model-job';
import { useDoneNotice } from './use-done-notice';

afterEach(cleanup);

const v = (jobId: string, base: number | null = null): ModelVersion => ({
  job: succeededJob({ jobId }),
  base,
});

function setup(initial: { versions: ModelVersion[]; viewing: boolean }) {
  return renderHook((props) => useDoneNotice(props), { initialProps: initial });
}

describe('useDoneNotice', () => {
  it('보는 동안 다 만들면 알리지 않는다', () => {
    const { result, rerender } = setup({ versions: [], viewing: true });
    rerender({ versions: [v('mjb_1')], viewing: true });
    expect(result.current.unseen).toBeNull();
    expect(result.current.notice).toBeNull();
  });

  it('다른 것을 보는 동안 다 만들면 점 · 알림, 보면 둘 다 지운다', () => {
    const { result, rerender } = setup({ versions: [], viewing: false });
    rerender({ versions: [v('mjb_1')], viewing: false });
    expect(result.current.unseen).toBe(0);
    expect(result.current.notice).toBe(0);

    rerender({ versions: [v('mjb_1')], viewing: true });
    expect(result.current.unseen).toBeNull();
    expect(result.current.notice).toBeNull();

    // 다시 다른 것을 봐도 이미 본 모양은 알리지 않는다
    rerender({ versions: [v('mjb_1')], viewing: false });
    expect(result.current.unseen).toBeNull();
  });

  it('닫으면 알림만 닫고 점은 볼 때까지 남는다. 다음 모양은 다시 알린다', () => {
    const { result, rerender } = setup({ versions: [], viewing: false });
    rerender({ versions: [v('mjb_1')], viewing: false });
    act(() => result.current.dismiss());
    expect(result.current.notice).toBeNull();
    expect(result.current.unseen).toBe(0);

    rerender({ versions: [v('mjb_1'), v('mjb_2', 0)], viewing: false });
    expect(result.current.unseen).toBe(1);
    expect(result.current.notice).toBe(1);
  });

  it('처음부터 있던 모양은 알리지 않고, 목록이 줄면 처음부터', () => {
    const { result, rerender } = setup({
      versions: [v('mjb_1')],
      viewing: false,
    });
    expect(result.current.unseen).toBeNull();

    rerender({ versions: [], viewing: false });
    rerender({ versions: [v('mjb_9')], viewing: false });
    expect(result.current.unseen).toBe(0);
  });
});
