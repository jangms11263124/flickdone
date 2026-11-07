import { describe, expect, it } from 'vitest';
import type { TextToModelStep } from '../hooks/use-text-to-model';
import { GEN_CHIP_NAME, genChipName, genStatus } from './gen-status';
import type { ModelVersion } from './model-versions';
import { interpretation, modelJob, succeededJob } from './test-model-job';

const version: ModelVersion = {
  job: succeededJob(),
  interpretation: interpretation(),
  base: null,
};
const confirm: TextToModelStep = {
  step: 'confirm',
  text: '고양이',
  interpretation: interpretation(),
};

describe('genChipName', () => {
  it('처음 모양의 대상 이름, 없으면 지금 해석의 대상, 그것도 없으면 말로 만들기', () => {
    expect(genChipName({ step: 'idle' }, [version])).toBe('아기 고양이 피규어');
    expect(genChipName(confirm, [])).toBe('아기 고양이 피규어');
    expect(genChipName({ step: 'interpreting', text: '고양이' }, [])).toBe(
      GEN_CHIP_NAME,
    );
  });
});

describe('genStatus', () => {
  it('아무것도 하지 않은 빈 칩은 막지 않는다', () => {
    expect(genStatus({ step: 'idle' }, null, [], GEN_CHIP_NAME)).toBeNull();
  });

  it('확인 · 되물음 중이면 확인 필요, 만드는 중이면 만드는 중, 다 만들었으면 확정 필요', () => {
    expect(genStatus(confirm, null, [], '아기 고양이 피규어')).toEqual({
      badge: { text: '확인 필요', tone: 'warning' },
      todo: '만들 내용을 확인해주세요',
    });
    const job: TextToModelStep = { step: 'job', jobId: 'mjb_1' };
    expect(
      genStatus(job, modelJob({ status: 'GPU_RUNNING' }), [], 'x')?.badge.text,
    ).toBe('만드는 중');
    // 다 만든 모양을 고치는 동안에도 만드는 중이 먼저다
    expect(
      genStatus(job, modelJob({ status: 'WAITING_GPU' }), [version], 'x')?.todo,
    ).toBe('모양을 다 만들 때까지 기다려주세요');
    expect(
      genStatus({ step: 'idle' }, null, [version], '아기 고양이 피규어'),
    ).toEqual({
      badge: { text: '확정 필요', tone: 'warning' },
      todo: '아기 고양이 피규어 모양을 확정해주세요',
    });
    expect(
      genStatus({ step: 'idle' }, null, [version], GEN_CHIP_NAME)?.todo,
    ).toBe('만든 모양을 확정해주세요');
  });
});
