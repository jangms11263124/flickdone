import { MAX_INTERPRET_TEXT } from './interpret';

/**
 * 모델 없이 보낸 글을 견적의 요청 글(POST /quotes requestText)로 묶는다. 보낸 순서대로 줄을 바꿔 잇고, 없으면 보내지 않는다.
 * 제작 조건 화면이 파일 분석 뒤 이 글로 해석을 한 번 부른다 (docs/screens.md 5장 37번)
 */
export function startRequestText(notes: readonly string[]): string | undefined {
  const text = notes
    .map((note) => note.trim())
    .filter(Boolean)
    .join('\n');
  return text ? text.slice(0, MAX_INTERPRET_TEXT) : undefined;
}
