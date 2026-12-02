import { describe, expect, it } from 'vitest';
import type { ModelJobOperation } from '../api/model-jobs-api';
import { holePosition, opBadges, opLabel, opsTitle } from './precise-ops';

const hole = (
  overrides: Partial<Extract<ModelJobOperation, { op: 'HOLE' }>> = {},
): Extract<ModelJobOperation, { op: 'HOLE' }> => ({
  op: 'HOLE',
  face: 'TOP',
  diameterMm: 5,
  through: true,
  ...overrides,
});

describe('precise-ops', () => {
  it('구멍: 와이어프레임 제목 · 배지 (윗면 · 가운데 · 지름 5.0mm · 끝까지)', () => {
    expect(opsTitle([hole()])).toBe('윗면 가운데에 구멍을 뚫었어요');
    expect(opBadges(hole())).toEqual([
      '윗면',
      '가운데',
      '지름 5.0mm',
      '끝까지',
    ]);
    expect(opLabel(hole())).toBe('구멍 · 윗면 가운데');
  });

  it('구멍 깊이 · 면을 정하지 않으면 윗면으로 읽는다', () => {
    expect(
      opBadges(hole({ face: undefined, through: undefined, depthMm: 3 })),
    ).toEqual(['윗면', '가운데', '지름 5.0mm', '깊이 3.0mm']);
  });

  it('구멍 위치: 면을 마주 본 쪽 기준 방향, 가운데가 아니면 제목에 가운데를 붙이지 않는다', () => {
    const front = hole({ face: 'FRONT', offsetMm: { u: 5, v: 3 } });
    expect(holePosition(front)).toBe('가운데에서 오른쪽 5.0mm · 위쪽 3.0mm');
    expect(opsTitle([front])).toBe('앞면에 구멍을 뚫었어요');
    expect(opLabel(front)).toBe('구멍 · 앞면');
    // 윗면은 +Y가 뒤, 밑면은 v가 −Y라 v+가 앞
    expect(holePosition(hole({ offsetMm: { v: -2 } }))).toBe(
      '가운데에서 앞쪽 2.0mm',
    );
    expect(holePosition(hole({ face: 'BOTTOM', offsetMm: { v: 2 } }))).toBe(
      '가운데에서 앞쪽 2.0mm',
    );
    expect(holePosition(hole({ offsetMm: { u: 0, v: 0 } }))).toBe('가운데');
  });

  it('크기 맞추기: 방향 이름과 을/를, 제목은 필요한 자리만', () => {
    const height: ModelJobOperation = {
      op: 'RESIZE',
      axis: 'Z',
      targetMm: 40,
      keepProportions: true,
    };
    expect(opsTitle([height])).toBe('높이를 40mm로 맞췄어요');
    expect(opBadges(height)).toEqual(['높이 40.0mm', '비율 유지']);
    expect(opLabel(height)).toBe('크기 · 높이');
    expect(opsTitle([{ op: 'RESIZE', axis: 'LONGEST', targetMm: 12.5 }])).toBe(
      '가장 긴 변을 12.5mm로 맞췄어요',
    );
    expect(
      opBadges({
        op: 'RESIZE',
        axis: 'X',
        targetMm: 60,
        keepProportions: false,
      }),
    ).toEqual(['가로 60.0mm', '이 방향만']);
  });

  it('키링 고리: 기본 윗면 · 구멍 4mm · 두께 2mm', () => {
    const loop: ModelJobOperation = { op: 'KEYRING_LOOP' };
    expect(opsTitle([loop])).toBe('윗면에 키링 고리를 달았어요');
    expect(opBadges(loop)).toEqual(['윗면', '고리 구멍 4.0mm', '두께 2.0mm']);
    expect(opLabel({ ...loop, face: 'BACK' })).toBe('키링 고리 · 뒷면');
  });

  it('키링 구멍: 자리 · 크기를 서버가 정해 치수 배지 없이 자리만 (S15P31D110-371)', () => {
    const keyringHole: ModelJobOperation = { op: 'KEYRING_HOLE' };
    expect(opsTitle([keyringHole])).toBe('키링 구멍을 뚫었어요');
    expect(opBadges(keyringHole)).toEqual(['모양에 맞춘 자리']);
    expect(opLabel(keyringHole)).toBe('키링 구멍');
    expect(
      opsTitle([{ op: 'RESIZE', axis: 'Z', targetMm: 40 }, keyringHole]),
    ).toBe('크기를 맞추고 키링 구멍을 뚫었어요');
  });

  it('연산이 여럿이면 한 일을 처음 나온 순서대로 잇는다', () => {
    expect(
      opsTitle([
        { op: 'RESIZE', axis: 'Z', targetMm: 40 },
        hole(),
        hole({ face: 'FRONT' }),
        { op: 'KEYRING_LOOP' },
      ]),
    ).toBe('크기를 맞추고 구멍 2개를 뚫고 키링 고리를 달았어요');
    expect(opsTitle([hole(), { op: 'RESIZE', axis: 'Z', targetMm: 40 }])).toBe(
      '구멍을 뚫고 크기를 맞췄어요',
    );
    expect(opsTitle([])).toBe('모양을 고쳤어요');
  });
});
