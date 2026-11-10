/**
 * 재질 · 후처리 이름을 못 찾았을 때(목록을 받지 못했거나 판매를 멈춘 항목) 고객 화면에 보일 대체 문구.
 * ABS_LIKE · SUPPORT_REMOVAL 같은 코드는 고객이 읽을 수 없어 보이지 않는다 (S15P31D110-310)
 */
export const UNKNOWN_MATERIAL_LABEL = '선택한 재질';
export const UNKNOWN_FINISH_LABEL = '선택한 후처리';

/** 후처리 이름들. 이름을 못 찾은 것은 하나로 모아 끝에 한 번만 적는다('선택한 후처리', 여럿이면 '선택한 후처리 2개') */
export function finishLabels(
  names: readonly (string | undefined)[],
  unknownLabel: string = UNKNOWN_FINISH_LABEL,
): string[] {
  const known = names.filter((name): name is string => Boolean(name));
  const unknown = names.length - known.length;
  if (unknown === 0) return known;
  return [
    ...known,
    unknown === 1 ? unknownLabel : `${unknownLabel} ${unknown}개`,
  ];
}
