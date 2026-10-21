/** 알려진 연락처·URL·토큰과 라벨이 붙은 이름·주소를 저장 전에 가린다. */
export function maskIntakeLog(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL]')
    .replace(/(?:\+82[- .]?)?0?1[016789][- .]?\d{3,4}[- .]?\d{4}/g, '[PHONE]')
    .replace(/https?:\/\/[^\s"<>]+/g, '[URL]')
    .replace(/Bearer\s+[^\s"<>]+/gi, 'Bearer [MASKED]')
    .replace(
      /(이름|성명|주소|name|address)(\s*[":=：]\s*)[^\n,"}]+/gi,
      '$1$2[PERSONAL]',
    );
}
