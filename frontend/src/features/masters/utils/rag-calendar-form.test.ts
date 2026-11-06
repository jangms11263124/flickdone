import { describe, expect, it } from 'vitest';
import { samplePolicy } from '../test/sample-policy';
import {
  addHoliday,
  calendarToForm,
  changedCalendarFormFields,
  isRealDate,
  validateCalendarForm,
} from './calendar-form';
import {
  changedRagFormFields,
  ragToForm,
  validateRagForm,
  type RagForm,
} from './rag-form';

const rag = samplePolicy.settings.RAG; // top_k 5, 하한 0.5, 상한 2, 기본 1
const start = ragToForm(rag);

function errorsOf(form: RagForm) {
  const result = validateRagForm(form, rag);
  if (result.ok) throw new Error('오류가 있어야 한다');
  return result.errors;
}

describe('이력 보정(RAG) 입력 검증', () => {
  it('고치지 않은 폼은 처음 값을 그대로 돌려준다', () => {
    expect(validateRagForm(start, rag)).toEqual({ ok: true, value: rag });
  });

  it('숫자로 바꿔 값 전체를 만든다', () => {
    expect(
      validateRagForm(
        {
          topK: '8',
          clampMin: '0.7',
          clampMax: ' 1.8 ',
          defaultWhenNoMatch: '1',
        },
        rag,
      ),
    ).toEqual({
      ok: true,
      value: {
        top_k: 8,
        clamp_min: 0.7,
        clamp_max: 1.8,
        default_when_no_match: 1,
      },
    });
  });

  it('형식과 범위를 서버 규칙(양수)대로 검사한다', () => {
    const errors = errorsOf({
      topK: '0',
      clampMin: '0',
      clampMax: 'abc',
      defaultWhenNoMatch: '101',
    });
    expect(errors.topK).toContain('0보다 큰');
    expect(errors.clampMin).toContain('0보다 큰');
    expect(errors.clampMax).toContain('숫자');
    expect(errors.defaultWhenNoMatch).toBe('100 이하로 입력해주세요.');
    expect(errorsOf({ ...start, topK: '2.5' }).topK).toContain('정수');
  });

  it('하한이 상한보다 크면 상한 칸에 알려 준다', () => {
    expect(errorsOf({ ...start, clampMin: '2.5' }).clampMax).toContain(
      '하한 이상',
    );
    // 같으면 괜찮다 (서버: clamp_min <= clamp_max)
    expect(
      validateRagForm({ ...start, clampMin: '2', clampMax: '2' }, rag).ok,
    ).toBe(true);
  });

  it('바뀐 칸만 알려 준다', () => {
    expect(changedRagFormFields(start, start)).toEqual([]);
    expect(
      changedRagFormFields({ ...start, topK: '9', clampMax: ' 2 ' }, start),
    ).toEqual(['topK']);
  });
});

describe('휴일(CALENDAR) 입력', () => {
  it('실제로 있는 날짜만 받는다', () => {
    expect(isRealDate('2026-10-09')).toBe(true);
    expect(isRealDate('2028-02-29')).toBe(true);
    expect(isRealDate('2026-02-29')).toBe(false);
    expect(isRealDate('2026-13-01')).toBe(false);
    expect(isRealDate('2026-1-1')).toBe(false);
    expect(isRealDate('')).toBe(false);
  });

  it('휴일을 날짜순으로 추가하고 빈 값 · 없는 날짜 · 중복은 거절한다', () => {
    expect(addHoliday(['2026-12-25'], '2026-10-09')).toEqual({
      ok: true,
      holidays: ['2026-10-09', '2026-12-25'],
    });
    expect(addHoliday([], '  ')).toMatchObject({ ok: false });
    expect(addHoliday([], '2026-02-30')).toMatchObject({
      ok: false,
      error: expect.stringContaining('2026-10-09처럼'),
    });
    expect(addHoliday(['2026-10-09'], '2026-10-09')).toEqual({
      ok: false,
      error: '이미 등록된 휴일이에요.',
    });
  });

  it('저장 값은 날짜순이고 없는 날짜가 섞여 있으면 막는다', () => {
    expect(
      validateCalendarForm({
        holidays: ['2026-12-25', '2026-10-09'],
        draft: '',
      }),
    ).toEqual({
      ok: true,
      value: { holidays: ['2026-10-09', '2026-12-25'] },
    });
    expect(
      validateCalendarForm({ holidays: ['2026-02-30'], draft: '' }),
    ).toMatchObject({
      ok: false,
      errors: { holidays: expect.stringContaining('2026-02-30') },
    });
    expect(validateCalendarForm({ holidays: [], draft: '' })).toEqual({
      ok: true,
      value: { holidays: [] },
    });
  });

  it('고른 날짜를 목록에 넣지 않았으면 저장을 막고 이유를 알려 준다', () => {
    const result = validateCalendarForm({
      holidays: ['2026-10-09'],
      draft: '2026-11-11',
    });
    expect(result).toMatchObject({
      ok: false,
      errors: { holidays: expect.stringContaining('휴일 추가') },
    });
    expect(!result.ok && result.errors.holidays).toContain('2026-11-11');
    // 공백뿐인 값은 고른 날짜가 아니다
    expect(validateCalendarForm({ holidays: [], draft: '  ' }).ok).toBe(true);
  });

  it('순서만 다르면 바뀐 것으로 보지 않는다', () => {
    const initial = calendarToForm({
      holidays: ['2026-12-25', '2026-10-09'],
    });
    expect(initial.holidays).toEqual(['2026-10-09', '2026-12-25']);
    expect(
      changedCalendarFormFields(
        { holidays: ['2026-12-25', '2026-10-09'], draft: '' },
        initial,
      ),
    ).toEqual([]);
    expect(
      changedCalendarFormFields(
        { holidays: ['2026-10-09'], draft: '' },
        initial,
      ),
    ).toEqual(['holidays']);
  });

  it('목록에 넣지 않은 날짜가 남아 있으면 바뀐 것으로 본다 (저장 버튼이 꺼지지 않게)', () => {
    const initial = calendarToForm({ holidays: ['2026-10-09'] });
    expect(
      changedCalendarFormFields({ ...initial, draft: '2026-11-11' }, initial),
    ).toEqual(['holidays']);
  });
});
