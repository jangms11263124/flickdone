/**
 * 문자열을 UTF-16 코드 단위 순서로 비교한다. 비교 함수 없는 `sort()`와 같은 순서다.
 * `localeCompare`는 대소문자·기호 순서가 달라져 DB 정렬·기존 기대값과 어긋날 수 있다.
 */
export const byCodeUnit = (a: string, b: string) =>
  a < b ? -1 : Number(a > b);
