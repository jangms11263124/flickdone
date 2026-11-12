/**
 * 보낸 글들을 해석에 보낼 한 글로 잇는다(띄어쓰기 한 칸). 덧붙이기 · 길이 검사 · 말풍선 나누기가 모두 이 규칙을 쓴다
 */
export function joinTexts(parts: readonly string[]): string {
  return parts.join(' ');
}

/**
 * 대화에 보일 고객 글(말풍선). 확인 카드 · 되물음 뒤에 더 쓴 글은 처음 글에 덧붙여 한 글로 다시 해석하지만
 * (해석 API는 앞 회차를 기억하지 않는다), 말풍선은 보낸 차례대로 나눠 보인다.
 * 나눈 글이 없거나 이어 붙인 것이 그 글과 다르면(이 탭에 적어 둔 옛 기록 등) 한 말풍선으로 둔다
 */
export function sentTexts(text: string, parts?: unknown): readonly string[] {
  if (
    Array.isArray(parts) &&
    parts.length > 0 &&
    parts.every(
      (part: unknown): part is string =>
        typeof part === 'string' && part.length > 0,
    ) &&
    joinTexts(parts) === text
  ) {
    return parts;
  }
  return [text];
}
