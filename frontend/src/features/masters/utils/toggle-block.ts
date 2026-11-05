import type { Finish, Material } from '../api/masters-api';

/**
 * 재질의 비활성화·다시 활성화를 막는 이유. 없으면 null. 서버 검증(backend/src/policy/policy-edit.ts)과 같은 기준이라
 * 눌러 보기 전에 이유를 알려 주고, 눌러서 400을 받는 일을 줄인다.
 * - 비활성화: 활성 재질이 1개 이상 남아야 한다
 * - 다시 활성화: 사용 중인 재질은 필수 후공정을 모두 허용해야 한다. 비활성 재질은 필수 후공정을 빼고 저장할 수 있어서
 *   그대로 활성화하면 거절된다
 */
export function materialToggleBlock(
  material: Material,
  materials: readonly Material[],
  finishes: readonly Finish[],
): string | null {
  if (material.active) {
    const otherActive = materials.some(
      (m) => m.active && m.code !== material.code,
    );
    return otherActive
      ? null
      : '활성 재질이 1개 이상 있어야 해서 마지막 재질은 비활성화할 수 없어요.';
  }
  const missing = finishes.filter(
    (f) => f.required && !material.finishesAllowed.includes(f.code),
  );
  return missing.length > 0
    ? `필수 후공정(${missing.map((f) => f.name).join(', ')})이 허용 후공정에 없어서 활성화할 수 없어요. 편집에서 먼저 허용해주세요.`
    : null;
}

/** 후공정의 비활성화를 막는 이유. 없으면 null. 필수 후공정은 비활성화할 수 없다 */
export function finishToggleBlock(finish: Finish): string | null {
  return finish.active && finish.required
    ? '필수 후공정은 비활성화할 수 없어요.'
    : null;
}
