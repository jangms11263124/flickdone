import { describe, expect, it } from 'vitest';
import { modelJobsPreviewEnabled } from './model-jobs-flag';
import {
  createBody,
  draftFromJob,
  draftErrors,
  draftSpecLine,
  initialDraft,
  isDraftEdited,
  isEmptyEdit,
  jobSpecLine,
} from './plan-draft';
import { interpretation, modelJob } from './test-model-job';

describe('initialDraft', () => {
  it('해석의 가장 긴 변 · 키링 고리 값을 그대로 쓴다', () => {
    expect(initialDraft(interpretation())).toEqual({
      size: '40',
      keyring: { enabled: true, hole: '4', band: '2' },
    });
  });

  it('크기가 없으면 40mm, 고리가 없으면 고리 줄 없음, 고리 값이 없으면 4 · 2mm', () => {
    const noResize = interpretation({
      plan: {
        generative: interpretation().plan!.generative,
        operations: [{ op: 'KEYRING_LOOP' }],
      },
    });
    expect(initialDraft(noResize)).toEqual({
      size: '40',
      keyring: { enabled: true, hole: '4', band: '2' },
    });
    const bare = interpretation({
      plan: { generative: interpretation().plan!.generative, operations: [] },
    });
    expect(initialDraft(bare).keyring).toBeNull();
  });

  it('접수했던 작업의 크기 · 고리 값으로 되살리고, 작업에 고리가 없으면 끈 상태', () => {
    expect(
      draftFromJob(
        modelJob({
          output: { maxDimensionMm: 120, minWallMm: 0.6 },
          plan: {
            generative: interpretation().plan!.generative,
            operations: [
              { op: 'KEYRING_LOOP', holeDiameterMm: 6, bandThicknessMm: 3 },
            ],
          },
        }),
        interpretation(),
      ),
    ).toEqual({
      size: '120',
      keyring: { enabled: true, hole: '6', band: '3' },
    });
    expect(
      draftFromJob(
        modelJob({
          plan: {
            generative: interpretation().plan!.generative,
            operations: [],
          },
        }),
        interpretation(),
      ).keyring,
    ).toEqual({ enabled: false, hole: '4', band: '2' });
  });
});
describe('draftErrors', () => {
  it('크기 5~200 · 구멍 2~10 · 두께 1~5mm를 벗어나거나 비면 오류', () => {
    const interp = interpretation();
    expect(
      draftErrors(
        { size: '201', keyring: { enabled: true, hole: '1', band: '' } },
        interp,
      ),
    ).toEqual({
      size: '5~200mm로 적어주세요',
      hole: '2~10mm로 적어주세요',
      band: '1~5mm로 적어주세요',
    });
    expect(
      draftErrors(
        { size: '5', keyring: { enabled: true, hole: '10', band: '1' } },
        interp,
      ),
    ).toEqual({});
  });

  it('고리를 끄면 고리 칸은 보지 않고, 새로 만들기가 아니면 크기 칸을 보지 않는다', () => {
    expect(
      draftErrors(
        { size: '40', keyring: { enabled: false, hole: '', band: '' } },
        interpretation(),
      ),
    ).toEqual({});
    const shapeEdit = interpretation({
      kind: 'SHAPE_EDIT',
      plan: {
        generative: {
          mode: 'SHAPE_EDIT',
          promptEn: 'Spread the wings out wide.',
        },
        operations: [],
      },
    });
    expect(draftErrors({ size: '', keyring: null }, shapeEdit)).toEqual({});
  });
});

describe('createBody', () => {
  it('새로 만들면 가장 긴 변 크기 맞춤 대신 output.maxDimensionMm, 고리는 고친 값으로', () => {
    const body = createBody(interpretation(), {
      size: '60',
      keyring: { enabled: true, hole: '5', band: '2.5' },
    });
    expect(body).toEqual({
      plan: {
        generative: interpretation().plan!.generative,
        operations: [
          { op: 'KEYRING_LOOP', holeDiameterMm: 5, bandThicknessMm: 2.5 },
        ],
      },
      output: { maxDimensionMm: 60 },
      interpretationId: 'int_1',
    });
  });

  it('고리를 끄면 고리 연산을 빼고, 다른 연산은 순서대로 둔다', () => {
    const interp = interpretation({
      plan: {
        generative: interpretation().plan!.generative,
        operations: [
          { op: 'HOLE', face: 'BOTTOM', diameterMm: 3, depthMm: 4 },
          { op: 'KEYRING_LOOP' },
        ],
      },
    });
    const body = createBody(interp, {
      size: '40',
      keyring: { enabled: false, hole: '4', band: '2' },
    });
    expect(body.plan.operations).toEqual([
      { op: 'HOLE', face: 'BOTTOM', diameterMm: 3, depthMm: 4 },
    ]);
  });

  it('생성형 단계 없이 보낼 연산이 없을 때만 빈 편집', () => {
    const keyringOnly = interpretation({
      kind: 'PRECISE_EDIT',
      plan: { generative: null, operations: [{ op: 'KEYRING_LOOP' }] },
    });
    const off = {
      size: '40',
      keyring: { enabled: false, hole: '4', band: '2' },
    };
    expect(isEmptyEdit(keyringOnly, off)).toBe(true);
    expect(isEmptyEdit(keyringOnly, initialDraft(keyringOnly))).toBe(false);

    // 다른 연산이 남거나, 생성형 단계가 있으면(새로 만들기 · 형태 편집) 보낼 것이 있다
    const withHole = interpretation({
      kind: 'PRECISE_EDIT',
      plan: {
        generative: null,
        operations: [
          { op: 'HOLE', face: 'TOP', diameterMm: 5, through: true },
          { op: 'KEYRING_LOOP' },
        ],
      },
    });
    expect(isEmptyEdit(withHole, off)).toBe(false);
    expect(isEmptyEdit(interpretation(), off)).toBe(false);
  });

  it('올린 파일을 고치면 원본 파일을 보내고 크기는 보내지 않는다', () => {
    const interp = interpretation({
      kind: 'PRECISE_EDIT',
      plan: {
        generative: null,
        operations: [{ op: 'RESIZE', axis: 'LONGEST', targetMm: 80 }],
      },
    });
    expect(createBody(interp, initialDraft(interp), 'fil_1')).toEqual({
      plan: {
        generative: null,
        operations: [{ op: 'RESIZE', axis: 'LONGEST', targetMm: 80 }],
      },
      sourceFileId: 'fil_1',
      interpretationId: 'int_1',
    });
  });
});

describe('한 줄 요약', () => {
  it('고친 값이 있으면 다시 쓰는 줄: 대상 · 가장 긴 변 · 키링 고리', () => {
    const interp = interpretation();
    const edited = {
      size: '60',
      keyring: { enabled: true, hole: '4', band: '2' },
    };
    expect(isDraftEdited(initialDraft(interp), interp)).toBe(false);
    expect(isDraftEdited(edited, interp)).toBe(true);
    expect(draftSpecLine(edited, interp)).toBe(
      '아기 고양이 피규어 · 가장 긴 변 60mm · 키링 고리(구멍 4mm)',
    );
    expect(
      draftSpecLine(
        { ...edited, keyring: { ...edited.keyring, enabled: false } },
        interpretation({ subjectKo: undefined }),
      ),
    ).toBe('가장 긴 변 60mm');
  });

  it('접수한 작업도 같은 줄로 쓴다', () => {
    expect(jobSpecLine(modelJob(), '아기 고양이 피규어')).toBe(
      '아기 고양이 피규어 · 가장 긴 변 40mm · 키링 고리(구멍 4mm)',
    );
  });
});

describe('modelJobsPreviewEnabled', () => {
  it('개발 서버에서 1일 때만 켜고, 운영 빌드는 늘 끈다', () => {
    expect(modelJobsPreviewEnabled('development', '1')).toBe(true);
    expect(modelJobsPreviewEnabled('development', undefined)).toBe(false);
    expect(modelJobsPreviewEnabled('production', '1')).toBe(false);
  });
});
