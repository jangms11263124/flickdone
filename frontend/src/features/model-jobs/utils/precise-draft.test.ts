import { describe, expect, it } from 'vitest';
import type { ModelJobOperation } from '../api/model-jobs-api';
import {
  applyPreciseDraft,
  failedPlaces,
  preciseBody,
  preciseDraft,
  preciseErrors,
  preciseInputs,
} from './precise-draft';

const ops: ModelJobOperation[] = [
  { op: 'RESIZE', axis: 'Z', targetMm: 40, keepProportions: true },
  {
    op: 'HOLE',
    face: 'FRONT',
    diameterMm: 5,
    depthMm: 3,
    offsetMm: { u: 5 },
  },
  { op: 'HOLE', face: 'TOP', diameterMm: 6, through: true },
  { op: 'KEYRING_LOOP' },
];

describe('precise-draft 키링 구멍 (S15P31D110-371)', () => {
  const withKeyringHole: ModelJobOperation[] = [
    { op: 'RESIZE', axis: 'Z', targetMm: 40 },
    { op: 'KEYRING_HOLE' },
  ];

  it('키링 구멍은 고칠 칸이 없고 그대로 다시 보낸다', () => {
    expect(preciseInputs({ op: 'KEYRING_HOLE' })).toEqual([]);
    const draft = preciseDraft(withKeyringHole);
    expect(draft).toEqual([{ targetMm: '40' }, {}]);
    expect(preciseErrors(draft, withKeyringHole)).toEqual({});
    expect(
      applyPreciseDraft(withKeyringHole, [{ targetMm: '60' }, {}]),
    ).toEqual([
      { op: 'RESIZE', axis: 'Z', targetMm: 60 },
      { op: 'KEYRING_HOLE' },
    ]);
  });

  it('키링 구멍을 가리킨 실패는 그 줄에 자리를 찾지 못했다고 쓴다', () => {
    expect(
      failedPlaces(
        {
          code: 'OPERATION_FAILED',
          message: '',
          retryable: false,
          details: { operationIndex: 1 },
        },
        withKeyringHole,
      ).operations,
    ).toEqual({ 1: '키링 구멍을 낼 자리를 찾지 못했어요' });
  });
});

describe('precise-draft', () => {
  it('연산마다 고칠 칸: 끝까지 뚫는 구멍은 깊이가 없고, 고리는 기본값으로 채운다', () => {
    expect(ops.map((op) => preciseInputs(op).map((i) => i.key))).toEqual([
      ['targetMm'],
      ['diameterMm', 'depthMm'],
      ['diameterMm'],
      ['holeDiameterMm', 'bandThicknessMm'],
    ]);
    expect(preciseDraft(ops)).toEqual([
      { targetMm: '40' },
      { diameterMm: '5', depthMm: '3' },
      { diameterMm: '6' },
      { holeDiameterMm: '4', bandThicknessMm: '2' },
    ]);
  });

  it('범위를 벗어나거나 빈 칸은 오류 (계약 5.4)', () => {
    const draft = preciseDraft(ops);
    draft[0] = { targetMm: '300' };
    draft[1] = { diameterMm: '', depthMm: '0.2' };
    draft[3] = { holeDiameterMm: '11', bandThicknessMm: '2' };
    expect(preciseErrors(draft, ops)).toEqual({
      '0.targetMm': '1~210mm로 적어주세요',
      '1.diameterMm': '0.8~50mm로 적어주세요',
      '1.depthMm': '0.5~210mm로 적어주세요',
      '3.holeDiameterMm': '2~10mm로 적어주세요',
    });
    expect(preciseErrors(preciseDraft(ops), ops)).toEqual({});
  });

  it('고친 수치만 넣고 연산 순서 · 면 · 위치 · 끝까지는 그대로', () => {
    const draft = preciseDraft(ops);
    draft[0] = { targetMm: '35.5' };
    draft[1] = { diameterMm: '4', depthMm: '2' };
    draft[3] = { holeDiameterMm: '5', bandThicknessMm: '2.5' };
    expect(applyPreciseDraft(ops, draft)).toEqual([
      { op: 'RESIZE', axis: 'Z', targetMm: 35.5, keepProportions: true },
      {
        op: 'HOLE',
        face: 'FRONT',
        diameterMm: 4,
        depthMm: 2,
        offsetMm: { u: 5 },
      },
      { op: 'HOLE', face: 'TOP', diameterMm: 6, through: true },
      { op: 'KEYRING_LOOP', holeDiameterMm: 5, bandThicknessMm: 2.5 },
    ]);
    expect(preciseBody(ops.slice(2, 3), draft.slice(2, 3), 'int_1')).toEqual({
      plan: {
        generative: null,
        operations: [{ op: 'HOLE', face: 'TOP', diameterMm: 6, through: true }],
      },
      interpretationId: 'int_1',
    });
    expect(preciseBody(ops.slice(2, 3), draft.slice(2, 3))).not.toHaveProperty(
      'interpretationId',
    );
  });

  it('실패가 가리킨 곳: 고칠 칸이 있으면 칸, 칸이 없으면 연산 줄, 연산 밖이면 카드 아래 (이유를 버리지 않는다)', () => {
    const failure = (details: object) => ({
      code: 'PLAN_INVALID',
      message: '',
      retryable: false,
      details,
    });
    expect(
      failedPlaces(
        failure({
          fields: [
            {
              path: 'plan.operations.1.diameterMm',
              reason: '면보다 작아야 해요',
            },
            {
              path: 'plan.operations.0.axis',
              reason: '방향을 다시 적어주세요',
            },
            // 끝까지 뚫는 구멍에는 깊이 칸이 없다
            { path: 'plan.operations.2.depthMm', reason: '깊이를 빼주세요' },
            { path: 'plan.operations.3.constructor', reason: '고리를 다시' },
            { path: 'plan.operations.9.diameterMm', reason: '없는 연산' },
            { path: 'output.minWallMm', reason: '두께를 다시' },
          ],
        }),
        ops,
      ),
    ).toEqual({
      fields: { '1.diameterMm': '면보다 작아야 해요' },
      operations: {
        0: '방향을 다시 적어주세요',
        2: '깊이를 빼주세요',
        3: '고리를 다시',
      },
      general: ['없는 연산', '두께를 다시'],
    });
    expect(failedPlaces(failure({ operationIndex: 2 }), ops)).toEqual({
      fields: {},
      operations: { 2: '이 값으로 넣지 못했어요' },
      general: [],
    });
    expect(failedPlaces(failure({ operationIndex: 7 }), ops)).toEqual({
      fields: {},
      operations: {},
      general: ['이 값으로 넣지 못했어요'],
    });
    expect(failedPlaces(null, ops)).toEqual({
      fields: {},
      operations: {},
      general: [],
    });
  });
});
