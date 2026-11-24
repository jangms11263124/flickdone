/** 기본 sort()와 같은 UTF-16 코드 단위 순서로 두 글자를 비교한다(지역 설정에 따라 순서가 바뀌지 않는다) */
export const compareUtf16 = (a: string, b: string): number =>
  a < b ? -1 : Number(a > b);
