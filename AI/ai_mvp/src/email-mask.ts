/** AI/ai_mvp/src/email-mask.ts와 backend/src/ai/email-mask.ts는 동일한 복사본이므로 함께 수정한다. */
/** 이메일 형태의 부분 문자열을 순차 검사해 시작 위치마다 무제한 정규식을 재시도하지 않는다. */
export function maskEmails(text: string): string {
  const parts: string[] = [];
  let cursor = 0;
  let unchanged = 0;
  while (cursor < text.length) {
    const start = cursor;
    while (isLocal(text.charAt(cursor))) cursor++;
    if (start === cursor) {
      cursor++;
      continue;
    }
    if (text.charAt(cursor) !== '@') continue;
    const end = emailEnd(text, cursor + 1);
    if (end === -1) {
      cursor++;
      continue;
    }
    parts.push(text.slice(unchanged, start), '[EMAIL]');
    unchanged = end;
    cursor = end;
  }
  parts.push(text.slice(unchanged));
  return parts.join('');
}

function isLocal(char: string): boolean {
  return char.length === 1 && /[a-z0-9._%+-]/i.test(char);
}

function emailEnd(text: string, start: number): number {
  let end = -1;
  let letters = -1;
  for (let cursor = start; cursor < text.length; cursor++) {
    const char = text.charAt(cursor);
    if (!/[a-z0-9.-]/i.test(char)) break;
    if (char === '.') letters = cursor > start ? 0 : -1;
    else if (letters >= 0 && /[a-z]/i.test(char)) letters++;
    else letters = -1;
    if (letters >= 2) end = cursor + 1;
  }
  return end;
}
