import { eq } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { policySettings } from '../db/schema';

/** KST 날짜(YYYY-MM-DD). 납기·영업일 계산의 기준일 */
export const kstDate = (at: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(at);

/**
 * 영업일 달력(정책 `CALENDAR`)의 휴일.
 * 설정이 없거나 형식이 틀리면 `strict`는 예외(주문 생성·재제작 납기처럼 값을 저장하는 곳),
 * `lenient`는 빈 목록(목록 조회처럼 막지 않고 주말만 빼는 곳)
 */
export async function calendarHolidays(
  db: Pick<Tx, 'select'>,
  mode: 'strict' | 'lenient' = 'strict',
): Promise<string[]> {
  const [calendar] = await db
    .select({ value: policySettings.value })
    .from(policySettings)
    .where(eq(policySettings.key, 'CALENDAR'));
  const holidays = calendar?.value.holidays;
  if (
    Array.isArray(holidays) &&
    holidays.every((h): h is string => typeof h === 'string')
  )
    return holidays;
  if (mode === 'lenient') return [];
  throw new Error('영업일 달력 설정이 없습니다.');
}
