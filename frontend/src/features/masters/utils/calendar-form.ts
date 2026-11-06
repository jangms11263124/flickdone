import type { CalendarSetting } from '../api/masters-api';

/**
 * 휴일 목록은 날짜 글자(YYYY-MM-DD)의 배열이다. 서버(`z.iso.date()`)도 이 형식만 받는다.
 * draft는 날짜 칸에 골라 둔 날짜다. 휴일 추가를 눌러야 목록(holidays)에 들어가고, 저장 값에는 포함되지 않는다.
 */
export type CalendarForm = { holidays: string[]; draft: string };

export type CalendarField = 'holidays';
export type CalendarErrors = Partial<Record<CalendarField, string>>;

export const CALENDAR_FIELD_LABEL: Record<CalendarField, string> = {
  holidays: '휴일',
};

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 실제로 있는 날짜인지 (2026-02-30은 없는 날짜) */
export function isRealDate(text: string): boolean {
  const match = ISO_DATE.exec(text);
  if (!match) return false;
  const [year, month, day] = [match[1], match[2], match[3]].map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** 날짜 글자(YYYY-MM-DD)를 날짜순으로 정렬한 새 배열 */
export function sortDates(dates: readonly string[]): string[] {
  return [...dates].sort((a, b) => a.localeCompare(b));
}

export function calendarToForm(setting: CalendarSetting): CalendarForm {
  return { holidays: sortDates(setting.holidays), draft: '' };
}

/** 휴일 하나를 추가한다. 빈 값·없는 날짜·이미 있는 날짜는 오류 문구를 돌려준다 */
export function addHoliday(
  holidays: readonly string[],
  text: string,
): { ok: true; holidays: string[] } | { ok: false; error: string } {
  const date = text.trim();
  if (!date) return { ok: false, error: '추가할 날짜를 골라주세요.' };
  if (!isRealDate(date)) {
    return { ok: false, error: '날짜는 2026-10-09처럼 입력해주세요.' };
  }
  if (holidays.includes(date)) {
    return { ok: false, error: '이미 등록된 휴일이에요.' };
  }
  return { ok: true, holidays: sortDates([...holidays, date]) };
}

export type CalendarResult =
  { ok: true; value: CalendarSetting } | { ok: false; errors: CalendarErrors };

export function validateCalendarForm(form: CalendarForm): CalendarResult {
  // 고른 날짜를 목록에 넣지 않은 채 저장하면 그 날짜만 조용히 빠지므로 막고 알려 준다
  const pending = form.draft.trim();
  if (pending) {
    return {
      ok: false,
      errors: {
        holidays: `고른 날짜 ‘${pending}’가 아직 목록에 없어요. ‘휴일 추가’를 눌러 목록에 넣은 뒤 저장해주세요. 넣지 않으려면 날짜 칸을 비워주세요.`,
      },
    };
  }
  const bad = form.holidays.find((date) => !isRealDate(date));
  if (bad) {
    return {
      ok: false,
      errors: { holidays: `‘${bad}’은 올바른 날짜가 아니에요.` },
    };
  }
  return { ok: true, value: { holidays: sortDates(form.holidays) } };
}

export function changedCalendarFormFields(
  form: CalendarForm,
  initial: CalendarForm,
): CalendarField[] {
  const key = (value: CalendarForm) => sortDates(value.holidays).join(',');
  // 목록에 넣지 않은 날짜가 남아 있으면 저장 버튼을 눌러 이유를 볼 수 있게 변경으로 본다
  const pending = form.draft.trim() !== '';
  return pending || key(form) !== key(initial) ? ['holidays'] : [];
}

/** 서버 필드 이름 → 입력 칸 (서버 오류 경로 연결용) */
export const CALENDAR_SERVER_FIELDS = {
  holidays: 'holidays',
} as const satisfies Record<string, CalendarField>;
