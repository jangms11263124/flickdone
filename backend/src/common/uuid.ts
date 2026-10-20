import { randomBytes } from 'node:crypto';

/**
 * UUIDv7 (RFC 9562): 앞 48비트 = 밀리초 시각, 나머지는 난수.
 * 내부 PK는 애플리케이션에서 이 값으로 만든다 (docs/library-comparison.md, 시간순 정렬·인덱스 지역성).
 */
export function uuidv7(now = Date.now()): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(now, 0, 6);
  bytes[6] = 0x70 | (bytes[6]! & 0x0f); // version 7
  bytes[8] = 0x80 | (bytes[8]! & 0x3f); // variant 10
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
