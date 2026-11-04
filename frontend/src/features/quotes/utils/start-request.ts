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

/**
 * 예시 칩을 누르면 입력창 글에 예시를 더한다. 비어 있으면 예시만, 쓰던 글이 있으면 지우지 않고 뒤에 쉼표로 잇는다.
 * 같은 예시가 이미 들어 있으면 그대로 둔다
 */
export function addExample(draft: string, example: string): string {
  const text = draft.trimEnd();
  if (!text) return example;
  if (text.includes(example)) return draft;
  // 문장 부호로 끝났으면 쉼표를 또 붙이지 않는다
  const joined = /[,.!?]$/.test(text)
    ? `${text} ${example}`
    : `${text}, ${example}`;
  return joined.length > MAX_INTERPRET_TEXT ? draft : joined;
}
