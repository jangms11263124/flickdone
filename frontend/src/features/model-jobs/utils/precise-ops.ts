import type { ModelJobOperation } from '../api/model-jobs-api';
import { withObject } from './model-versions';
import { DEFAULT_BAND_MM, DEFAULT_HOLE_MM } from './plan-draft';
import { oneDecimal } from './result-checks';

/**
 * 정밀 연산(크기 맞추기 · 구멍 · 키링 고리 · 키링 구멍, 계약 5장)을 고객 말로 옮긴다.
 * 올린 파일 고치기 결과 카드(와이어프레임 EditUploaded "윗면 가운데에 구멍을 뚫었어요 · 윗면 · 가운데 · 지름 5.0mm · 끝까지 · ±0.1mm")와
 * 수치 고치기 카드가 쓴다
 */

export type Face = 'TOP' | 'BOTTOM' | 'FRONT' | 'BACK' | 'LEFT' | 'RIGHT';
type Axis = Extract<ModelJobOperation, { op: 'RESIZE' }>['axis'];
type HoleOp = Extract<ModelJobOperation, { op: 'HOLE' }>;

/** 정밀 연산이 맞추는 오차 (계약 5.1 "지정 수치는 ±0.1mm 안으로 맞춘다") */
export const PRECISION_MM = 0.1;

/** 면 이름 (계약 5.3 바운딩 박스 기준) */
export const FACE_NAME: Record<Face, string> = {
  TOP: '윗면',
  BOTTOM: '밑면',
  FRONT: '앞면',
  BACK: '뒷면',
  LEFT: '왼쪽 면',
  RIGHT: '오른쪽 면',
};

/** 크기를 맞춘 방향. 치수 칸 "크기 (mm) 가로 × 세로 × 높이"와 같은 순서다 */
export const AXIS_NAME: Record<Axis, string> = {
  X: '가로',
  Y: '세로',
  Z: '높이',
  LONGEST: '가장 긴 변',
};

/**
 * offsetMm u · v의 방향 이름 [u+, u−, v+, v−] (계약 5.3). 옆면은 그 면을 마주 본 사람의 오른쪽이 u+, 위가 v+다.
 * 윗면은 위에서 내려다볼 때 +Y(뒤)가 v+, 밑면은 v가 −Y라 v+가 앞이다
 */
const OFFSET_DIRECTION: Record<Face, [string, string, string, string]> = {
  TOP: ['오른쪽', '왼쪽', '뒤쪽', '앞쪽'],
  BOTTOM: ['오른쪽', '왼쪽', '앞쪽', '뒤쪽'],
  FRONT: ['오른쪽', '왼쪽', '위쪽', '아래쪽'],
  BACK: ['오른쪽', '왼쪽', '위쪽', '아래쪽'],
  LEFT: ['오른쪽', '왼쪽', '위쪽', '아래쪽'],
  RIGHT: ['오른쪽', '왼쪽', '위쪽', '아래쪽'],
};

/** 배지의 치수는 와이어프레임처럼 소수 한 자리("지름 5.0mm") */
export const mm = (value: number) => `${oneDecimal(value)}mm`;

/** 제목의 치수는 필요한 자리만("40mm" · "12.5mm") */
const DECIMAL = new Intl.NumberFormat('ko-KR', {
  maximumFractionDigits: 1,
  useGrouping: false,
});

/** 면을 정하지 않은 연산은 윗면 (계약 5.1 KEYRING_LOOP 기본 TOP, 구멍도 화면은 윗면으로 읽는다) */
export function faceOf(op: { face?: Face }): Face {
  return op.face ?? 'TOP';
}

/** 구멍 위치: 면 가운데면 '가운데', 아니면 "가운데에서 오른쪽 5.0mm · 뒤쪽 3.0mm" */
export function holePosition(op: HoleOp): string {
  const [uPlus, uMinus, vPlus, vMinus] = OFFSET_DIRECTION[faceOf(op)];
  const u = op.offsetMm?.u ?? 0;
  const v = op.offsetMm?.v ?? 0;
  const parts = [
    u !== 0 && `${u > 0 ? uPlus : uMinus} ${mm(Math.abs(u))}`,
    v !== 0 && `${v > 0 ? vPlus : vMinus} ${mm(Math.abs(v))}`,
  ].filter((part): part is string => !!part);
  return parts.length === 0 ? '가운데' : `가운데에서 ${parts.join(' · ')}`;
}

/** 구멍 깊이: 끝까지 뚫으면 '끝까지', 깊이를 정했으면 "깊이 3.0mm" (계약 5.1 depthMm 또는 through) */
function holeDepth(op: HoleOp): string[] {
  if (op.through) return ['끝까지'];
  return op.depthMm === undefined ? [] : [`깊이 ${mm(op.depthMm)}`];
}

/**
 * 키링 구멍(KEYRING_HOLE)은 자리 · 크기를 서버가 모양을 보고 정해 고객이 정한 값이 없다.
 * 어디에 뚫었는지는 결과의 KEYRING_HOLE 안내 줄(result-checks)이 알린다 (S15P31D110-371)
 */
export const KEYRING_HOLE_PLACE = '모양에 맞춘 자리';

/** 결과 카드 배지 (오차 ±0.1mm는 카드가 따로 붙인다) */
export function opBadges(op: ModelJobOperation): string[] {
  switch (op.op) {
    case 'HOLE':
      return [
        FACE_NAME[faceOf(op)],
        holePosition(op),
        `지름 ${mm(op.diameterMm)}`,
        ...holeDepth(op),
      ];
    case 'RESIZE':
      return [
        `${AXIS_NAME[op.axis]} ${mm(op.targetMm)}`,
        op.keepProportions === false ? '이 방향만' : '비율 유지',
      ];
    case 'KEYRING_LOOP':
      return [
        FACE_NAME[faceOf(op)],
        `고리 구멍 ${mm(op.holeDiameterMm ?? DEFAULT_HOLE_MM)}`,
        `두께 ${mm(op.bandThicknessMm ?? DEFAULT_BAND_MM)}`,
      ];
    case 'KEYRING_HOLE':
      return [KEYRING_HOLE_PLACE];
  }
}

/** 수치 고치기 카드의 줄 이름: "구멍 · 윗면 가운데" · "크기 · 높이" · "키링 고리 · 윗면" · "키링 구멍" */
export function opLabel(op: ModelJobOperation): string {
  switch (op.op) {
    case 'HOLE': {
      const position = holePosition(op);
      const face = FACE_NAME[faceOf(op)];
      const where = position === '가운데' ? `${face} 가운데` : face;
      return `구멍 · ${where}`;
    }
    case 'RESIZE':
      return `크기 · ${AXIS_NAME[op.axis]}`;
    case 'KEYRING_LOOP':
      return `키링 고리 · ${FACE_NAME[faceOf(op)]}`;
    case 'KEYRING_HOLE':
      return '키링 구멍';
  }
}

/** 연산 하나의 제목: "윗면 가운데에 구멍을 뚫었어요" · "높이를 40mm로 맞췄어요" · "윗면에 키링 고리를 달았어요" */
function singleTitle(op: ModelJobOperation): string {
  switch (op.op) {
    case 'HOLE': {
      const face = FACE_NAME[faceOf(op)];
      const where = holePosition(op) === '가운데' ? `${face} 가운데` : face;
      return `${where}에 구멍을 뚫었어요`;
    }
    case 'RESIZE':
      return `${withObject(AXIS_NAME[op.axis])} ${DECIMAL.format(op.targetMm)}mm로 맞췄어요`;
    case 'KEYRING_LOOP':
      return `${FACE_NAME[faceOf(op)]}에 키링 고리를 달았어요`;
    case 'KEYRING_HOLE':
      return '키링 구멍을 뚫었어요';
  }
}

/** [이어 쓰는 꼴, 끝맺는 꼴] */
function phrase(
  kind: ModelJobOperation['op'],
  count: number,
): [string, string] {
  switch (kind) {
    case 'HOLE':
      return count > 1
        ? [`구멍 ${count}개를 뚫고`, `구멍 ${count}개를 뚫었어요`]
        : ['구멍을 뚫고', '구멍을 뚫었어요'];
    case 'RESIZE':
      return ['크기를 맞추고', '크기를 맞췄어요'];
    case 'KEYRING_LOOP':
      return ['키링 고리를 달고', '키링 고리를 달았어요'];
    case 'KEYRING_HOLE':
      return ['키링 구멍을 뚫고', '키링 구멍을 뚫었어요'];
  }
}

/**
 * 정밀 편집 결과 카드 제목. 연산이 하나면 무엇을 어디에 했는지, 여럿이면 한 일을 처음 나온 순서대로 잇는다
 * ("크기를 맞추고 구멍 2개를 뚫었어요"). 자세한 값은 배지가 보인다
 */
export function opsTitle(ops: readonly ModelJobOperation[]): string {
  if (ops.length === 0) return '모양을 고쳤어요';
  if (ops.length === 1) return singleTitle(ops[0]);
  const counts = new Map<ModelJobOperation['op'], number>();
  for (const op of ops) counts.set(op.op, (counts.get(op.op) ?? 0) + 1);
  const phrases = [...counts].map(([kind, count]) => phrase(kind, count));
  const last = phrases.length - 1;
  return phrases
    .map(([joining, ending], index) => (index === last ? ending : joining))
    .join(' ');
}
