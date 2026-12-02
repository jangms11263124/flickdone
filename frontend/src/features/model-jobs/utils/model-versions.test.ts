import { describe, expect, it } from 'vitest';
import {
  addVersion,
  hasKeyring,
  hasResult,
  keyringKind,
  makingSeconds,
  pickableVersions,
  versionDirection,
  versionName,
  versionObject,
  versionTitle,
  withObject,
  type ModelVersion,
} from './model-versions';
import { modelJob, succeededJob } from './test-model-job';

const version = (
  overrides: Partial<ModelVersion> = {},
  job = succeededJob(),
): ModelVersion => ({ job, base: null, ...overrides });

describe('versionName · versionTitle', () => {
  it('0번은 처음 모양, 뒤로는 수정 N', () => {
    expect(versionName(0)).toBe('처음 모양');
    expect(versionName(3)).toBe('수정 3');
    expect(versionTitle(0)).toBe('처음 모양을 만들었어요');
    expect(versionTitle(1)).toBe('수정 1을 만들었어요');
    expect(versionTitle(2)).toBe('수정 2를 만들었어요');
  });

  it('숫자 끝소리에 맞춰 을/를 · 으로/로를 고른다', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12].map(versionObject)).toEqual([
      '수정 1을',
      '수정 2를',
      '수정 3을',
      '수정 4를',
      '수정 5를',
      '수정 6을',
      '수정 7을',
      '수정 8을',
      '수정 9를',
      '수정 10을',
      '수정 12를',
    ]);
    expect([0, 1, 2, 3, 6, 7, 10].map(versionDirection)).toEqual([
      '처음 모양으로',
      '수정 1로',
      '수정 2로',
      '수정 3으로',
      '수정 6으로',
      '수정 7로',
      '수정 10으로',
    ]);
  });
});

describe('withObject', () => {
  it('한글은 받침, 숫자는 읽는 소리, 영어는 모음으로 고른다', () => {
    expect(withObject('아기 고양이 키링')).toBe('아기 고양이 키링을');
    expect(withObject('작은 체스 말')).toBe('작은 체스 말을');
    expect(withObject('로봇 피규어')).toBe('로봇 피규어를');
    expect(withObject('bracket_v2')).toBe('bracket_v2를');
    expect(withObject('bracket_v3')).toBe('bracket_v3을');
    expect(withObject('cube')).toBe('cube를');
    expect(withObject('stand')).toBe('stand을');
    expect(withObject('아기 고양이 키링 ')).toBe('아기 고양이 키링을');
    expect(withObject(' ')).toBe('');
  });
});

describe('pickableVersions', () => {
  it('처음 모양과 가장 최근 수정 둘만 고른다. 하나면 고를 것이 없다', () => {
    expect(pickableVersions(1)).toEqual([]);
    expect(pickableVersions(2)).toEqual([0, 1]);
    expect(pickableVersions(4)).toEqual([0, 3]);
  });
});

describe('makingSeconds', () => {
  it('시작 시각부터 끝난 시각까지, 시작 시각이 없으면 접수 시각부터', () => {
    expect(makingSeconds(succeededJob())).toBe(128);
    expect(makingSeconds(succeededJob({ startedAt: null }))).toBe(188);
  });

  it('끝난 시각이 없으면 null', () => {
    expect(makingSeconds(modelJob())).toBeNull();
  });
});

describe('hasResult · addVersion · hasKeyring', () => {
  it('다 만들고 결과가 있을 때만 모양으로 친다', () => {
    expect(hasResult(succeededJob())).toBe(true);
    expect(hasResult(modelJob({ status: 'SUCCEEDED' }))).toBe(false);
    expect(hasResult(modelJob({ status: 'FAILED' }))).toBe(false);
  });

  it('같은 작업은 한 번만 붙인다', () => {
    const first = version();
    const list = addVersion([], first);
    expect(addVersion(list, version())).toBe(list);
    expect(
      addVersion(list, version({ base: 0 }, succeededJob({ jobId: 'mjb_2' }))),
    ).toHaveLength(2);
  });

  it('고친 모양은 바탕 모양의 고리를 거슬러 본다', () => {
    const plain = succeededJob({
      plan: {
        generative: { mode: 'GENERATE', promptEn: 'A cat.' },
        operations: [],
      },
    });
    const edit = succeededJob({
      jobId: 'mjb_2',
      kind: 'SHAPE_EDIT',
      plan: {
        generative: { mode: 'SHAPE_EDIT', promptEn: 'Curl the tail up.' },
        operations: [],
      },
    });
    const withLoop = [version(), version({ base: 0 }, edit)];
    const withoutLoop = [version({}, plain), version({ base: 0 }, edit)];
    expect(hasKeyring(withLoop, 1)).toBe(true);
    expect(hasKeyring(withoutLoop, 1)).toBe(false);
    expect(hasKeyring(withoutLoop, 5)).toBe(false);
    expect(keyringKind(withLoop, 1)).toBe('LOOP');
    expect(keyringKind(withoutLoop, 1)).toBeNull();
  });

  it('키링 구멍도 키링으로 본다 (S15P31D110-371)', () => {
    const keyringHole = succeededJob({
      plan: {
        generative: { mode: 'GENERATE', promptEn: 'A cat.' },
        operations: [{ op: 'KEYRING_HOLE' }],
      },
    });
    const edit = succeededJob({
      jobId: 'mjb_2',
      kind: 'PRECISE_EDIT',
      plan: {
        generative: null,
        operations: [{ op: 'RESIZE', axis: 'LONGEST', targetMm: 60 }],
      },
    });
    const versions = [version({}, keyringHole), version({ base: 0 }, edit)];
    expect(hasKeyring(versions, 1)).toBe(true);
    expect(keyringKind(versions, 1)).toBe('HOLE');
  });
});
