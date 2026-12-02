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

/**
 * 고객 화면의 재질 · 후처리 이름. 운영 이름에 붙은 영어 괄호를 뺀다: '고강도(Tough)' → '고강도', '연질(Flexible 80A)' → '연질'.
 * 한글이 든 괄호('(UV 차단)')는 정보라 남긴다. 괄호를 빼면 남는 글이 없는 이름(영어뿐)은 그대로 둔다
 */
export function customerCatalogName(name: string): string {
  const stripped = stripLatinParens(name).trim();
  return stripped || name;
}

const PAREN = /\(([^()]*)\)/g;
const HANGUL = /[가-힣]/;
const LATIN = /[A-Za-z]/;

/**
 * 한글 없이 영문이 든 괄호를 바로 앞 공백과 함께 뺀다.
 * 괄호를 먼저 찾고 안쪽을 따로 검사해, 긴 이름에서도 정규식이 되짚어 보지 않는다(선형 시간)
 */
function stripLatinParens(name: string) {
  let out = '';
  let last = 0;
  for (const match of name.matchAll(PAREN)) {
    const inner = match[1];
    if (HANGUL.test(inner) || !LATIN.test(inner)) continue;
    out += name.slice(last, match.index).trimEnd();
    last = match.index + match[0].length;
  }
  return out + name.slice(last);
}
