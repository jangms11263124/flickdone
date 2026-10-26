import Decimal from 'decimal.js';
import type { MachineProfile } from '../policy/policy.schema';
import {
  orientationCodes,
  orientationsSchema,
  type MeasuredOrientation,
} from './dfm.schema';

type Bbox = { x: Decimal.Value; y: Decimal.Value; z: Decimal.Value };
type Direction = 'ORIGINAL' | 'X_UP' | 'Y_UP';
const axes: Record<MeasuredOrientation['code'], Direction> = {
  ORIGINAL: 'ORIGINAL',
  ROT_X_180: 'ORIGINAL',
  ROT_X_90: 'Y_UP',
  ROT_X_270: 'Y_UP',
  ROT_Y_90: 'X_UP',
  ROT_Y_270: 'X_UP',
};
const priority = new Map<string, number>(
  orientationCodes.map((code, index) => [code, index]),
);

function dimensionsMatch(
  bbox: Bbox,
  rows: ReturnType<typeof orientationsSchema.parse>,
) {
  const expected = {
    ORIGINAL: [bbox.x, bbox.y, bbox.z],
    X_UP: [bbox.z, bbox.y, bbox.x],
    Y_UP: [bbox.x, bbox.z, bbox.y],
  } as const;
  return rows.every((o) => {
    const [x, y, z] = expected[axes[o.code]];
    return (
      o.bboxMm.z.eq(z) &&
      ((o.bboxMm.x.eq(x) && o.bboxMm.y.eq(y)) ||
        (o.bboxMm.x.eq(y) && o.bboxMm.y.eq(x)))
    );
  });
}

export class OrientationDimensionsMismatchError extends TypeError {
  constructor() {
    super('방향별 치수가 원본 형상과 일치하지 않습니다.');
    this.name = 'OrientationDimensionsMismatchError';
  }
}

/** 원본 우선, Z 최소·X_UP 우선·측정 코드 순서. 오버행 최소화는 하지 않는다. */
export function chooseBuildOrientation(
  bbox: Bbox,
  build: MachineProfile,
  measurements?: readonly MeasuredOrientation[],
) {
  const original = {
    code: 'ORIGINAL' as const,
    measurementCode: 'ORIGINAL',
    w: new Decimal(bbox.x),
    d: new Decimal(bbox.y),
    h: new Decimal(bbox.z),
    overhangRatio: undefined as string | undefined,
  };
  const fits = (o: typeof original | { w: Decimal; d: Decimal; h: Decimal }) =>
    o.h.lte(build.buildZMm) &&
    ((o.w.lte(build.buildXMm) && o.d.lte(build.buildYMm)) ||
      (o.d.lte(build.buildXMm) && o.w.lte(build.buildYMm)));
  const measured = measurements ? orientationsSchema.parse(measurements) : null;
  if (measured && !dimensionsMatch(bbox, measured))
    throw new OrientationDimensionsMismatchError();
  const candidates = measured
    ? measured.map((o) => ({
        code: axes[o.code],
        measurementCode: o.code,
        w: o.bboxMm.x,
        d: o.bboxMm.y,
        h: o.bboxMm.z,
        overhangRatio: o.overhangRatio.toString(),
      }))
    : [
        original,
        {
          ...original,
          code: 'X_UP' as const,
          measurementCode: 'ROT_Y_90',
          w: original.d,
          d: original.h,
          h: original.w,
        },
        {
          ...original,
          code: 'Y_UP' as const,
          measurementCode: 'ROT_X_90',
          w: original.w,
          d: original.h,
          h: original.d,
        },
      ];
  // 호출 순서가 바뀌어도 같은 결과가 나오도록 실제 측정 코드로 동률을 해소한다.
  candidates.sort((a, b) => {
    const height = a.h.comparedTo(b.h);
    if (height) return height;
    const rank = (code: Direction) =>
      ['ORIGINAL', 'X_UP', 'Y_UP'].indexOf(code);
    const axis = rank(a.code) - rank(b.code);
    if (axis) return axis;
    return (
      (priority.get(a.measurementCode) ?? 99) -
      (priority.get(b.measurementCode) ?? 99)
    );
  });
  const measuredOriginal =
    candidates.find((o) => o.measurementCode === 'ORIGINAL') ?? original;
  if (fits(measuredOriginal))
    return { ...measuredOriginal, buildVolume: 'PASS' as const };
  const rotated = candidates.find(fits);
  return rotated
    ? { ...rotated, buildVolume: 'WARN' as const }
    : { ...measuredOriginal, buildVolume: 'FAIL' as const };
}
