import { describe, expect, it } from 'vitest';
import type { ModelVersion } from './model-versions';
import { resultFileName } from './result-file-name';
import { interpretation, succeededJob } from './test-model-job';

const version = (
  jobId: string,
  subjectKo: string | undefined,
  overrides: Partial<ModelVersion> = {},
): ModelVersion => ({
  job: succeededJob({
    jobId,
    ...(jobId === 'mjb_1'
      ? {}
      : {
          kind: 'SHAPE_EDIT',
          sourceJobId: 'mjb_1',
          plan: { generative: null, operations: [] },
        }),
  }),
  interpretation: interpretation({ subjectKo }),
  base: jobId === 'mjb_1' ? null : 0,
  ...overrides,
});

describe('resultFileName', () => {
  it('처음 모양의 한국어 대상 이름을 쓰고, 수정 N이면 _수정을 붙인다', () => {
    const versions = [
      version('mjb_1', '아기 고양이 피규어'),
      version('mjb_2', '고양이'),
    ];
    expect(resultFileName(versions, 'mjb_1')).toBe('아기 고양이 피규어');
    expect(resultFileName(versions, 'mjb_2')).toBe('아기 고양이 피규어_수정');
  });

  it('처음 모양에 이름이 없으면 고른 모양의 이름, 둘 다 없으면 서버에 맡긴다', () => {
    expect(
      resultFileName(
        [version('mjb_1', undefined), version('mjb_2', '고양이 키링')],
        'mjb_2',
      ),
    ).toBe('고양이 키링_수정');
    expect(
      resultFileName(
        [version('mjb_1', undefined, { interpretation: undefined })],
        'mjb_1',
      ),
    ).toBeUndefined();
    expect(resultFileName([], 'mjb_1')).toBeUndefined();
  });

  it('서버가 거절할 글자는 _로 바꾸고 .stl과 앞뒤 공백을 뗀다', () => {
    const name = (subjectKo: string) =>
      resultFileName([version('mjb_1', subjectKo)], 'mjb_1');
    expect(name('1/10 축척: "용" <모형>?')).toBe('1_10 축척_ _용_ _모형__');
    expect(name('탭\t이름')).toBe('탭_이름');
    expect(name('  키링.STL ')).toBe('키링');
    expect(name('.stl')).toBeUndefined();
    expect(name('   ')).toBeUndefined();
  });

  it('100자(UTF-16)로 자르고 두 칸 글자를 반으로 자르지 않는다', () => {
    const name = (subjectKo: string) =>
      resultFileName([version('mjb_1', subjectKo)], 'mjb_1');
    expect(name('가'.repeat(120))).toBe('가'.repeat(100));
    const emoji = `${'가'.repeat(99)}🐱`;
    expect(name(emoji)).toBe('가'.repeat(99));
  });

  it('수정 N은 _수정까지 100자 안에 들게 줄기를 97자로 자른다', () => {
    const name = resultFileName(
      [version('mjb_1', '가'.repeat(120)), version('mjb_2', undefined)],
      'mjb_2',
    );
    expect(name).toBe(`${'가'.repeat(97)}_수정`);
    expect(name).toHaveLength(100);
  });

  it('올린 파일 고치기(처음 모양이 생성이 아님)는 서버의 "{원본 이름}_수정"에 맡긴다', () => {
    const edited = version('mjb_1', '브래킷', {
      job: succeededJob({
        kind: 'SHAPE_EDIT',
        sourceFileId: 'fil_1',
        plan: { generative: null, operations: [] },
      }),
    });
    expect(resultFileName([edited], 'mjb_1')).toBeUndefined();
  });
});
