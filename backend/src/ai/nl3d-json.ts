/** JSON.parse의 문법 검사에 더해, 이스케이프를 풀었을 때 같은 키인 경우도 거절한다. */
export function parseModelJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  const stack: (Set<string> | null)[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '{') stack.push(new Set());
    else if (char === '[') stack.push(null);
    else if (char === '}' || char === ']') stack.pop();
    else if (char === '"') {
      const start = i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
        i++;
      }
      let next = i + 1;
      while (next < text.length && ' \t\r\n'.includes(text[next]!)) next++;
      const keys = stack.at(-1);
      if (text[next] === ':' && keys) {
        const key = JSON.parse(text.slice(start, i + 1)) as string;
        if (keys.has(key)) throw new SyntaxError('MODEL_INVALID_OUTPUT');
        keys.add(key);
      }
    }
  }
  return parsed;
}
