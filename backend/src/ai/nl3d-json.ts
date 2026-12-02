/** start의 여는 따옴표에 짝인 닫는 따옴표 위치(없으면 글 길이 이상) */
function stringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && text[i] !== '"') {
    if (text[i] === '\\') i++;
    i++;
  }
  return i;
}

/** [start, end] 문자열 뒤에 ':'가 오면 객체 키로 보고, 같은 객체에 이미 있으면 거절한다 */
function checkDuplicateKey(
  text: string,
  start: number,
  end: number,
  keys: Set<string> | null | undefined,
) {
  let next = end + 1;
  while (next < text.length && ' \t\r\n'.includes(text[next]!)) next++;
  if (text[next] === ':' && keys) {
    const key = JSON.parse(text.slice(start, end + 1)) as string;
    if (keys.has(key)) throw new SyntaxError('MODEL_INVALID_OUTPUT');
    keys.add(key);
  }
}

/** JSON.parse의 문법 검사에 더해, 이스케이프를 풀었을 때 같은 키인 경우도 거절한다. */
export function parseModelJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  const stack: (Set<string> | null)[] = [];
  // 문자열은 닫는 따옴표까지 한 번에 건너뛰므로 for 대신 while로 위치를 옮긴다
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '{') stack.push(new Set());
    else if (char === '[') stack.push(null);
    else if (char === '}' || char === ']') stack.pop();
    else if (char === '"') {
      const start = i;
      i = stringEnd(text, start);
      checkDuplicateKey(text, start, i, stack.at(-1));
    }
    i++;
  }
  return parsed;
}
