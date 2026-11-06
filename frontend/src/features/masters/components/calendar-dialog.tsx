'use client';

import { useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Policy } from '../api/masters-api';
import {
  addHoliday,
  CALENDAR_FIELD_LABEL,
  CALENDAR_SERVER_FIELDS,
  calendarToForm,
  changedCalendarFormFields,
  validateCalendarForm,
  type CalendarForm,
} from '../utils/calendar-form';
import { GroupFieldset } from './form-parts';
import { SettingDialog } from './setting-dialog';

type CalendarDialogProps = {
  policy: Policy;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  onConflict: () => void;
};

/** 휴일(CALENDAR) 수정 (F4-02, S15P31D110-79). 영업일 · 납기 계산에서 이 날짜들을 뺀다 */
export function CalendarDialog({
  policy,
  onClose,
  onSaved,
  onConflict,
}: Readonly<CalendarDialogProps>) {
  const initial = policy.settings.CALENDAR;
  return (
    <SettingDialog
      policy={policy}
      settingKey="CALENDAR"
      title="휴일 수정"
      description="납기 계산에서 영업일로 세지 않는 날짜예요. 토요일 · 일요일은 따로 등록하지 않아도 빠져요. 저장하면 새 정책 버전이 만들어지고 바로 견적에 반영돼요."
      initial={calendarToForm(initial)}
      validate={validateCalendarForm}
      changedFields={changedCalendarFormFields}
      fieldLabel={CALENDAR_FIELD_LABEL}
      focusOrder={['holidays']}
      serverFields={CALENDAR_SERVER_FIELDS}
      successMessage="휴일을 수정했어요."
      onClose={onClose}
      onSaved={onSaved}
      onConflict={onConflict}
    >
      {({ form, errors, update }) => (
        <HolidayEditor
          holidays={form.holidays}
          draft={form.draft}
          error={errors.holidays}
          onChange={(patch) => update(patch, ['holidays'])}
        />
      )}
    </SettingDialog>
  );
}

function HolidayEditor({
  holidays,
  draft,
  error,
  onChange,
}: Readonly<{
  holidays: readonly string[];
  /** 날짜 칸에 골라 둔 날짜. 휴일 추가를 눌러야 목록에 들어간다 */
  draft: string;
  error?: string;
  onChange: (patch: Partial<CalendarForm>) => void;
}>) {
  const idBase = useId();
  const [draftError, setDraftError] = useState<string>();

  const add = () => {
    const result = addHoliday(holidays, draft);
    if (!result.ok) {
      setDraftError(result.error);
      return;
    }
    setDraftError(undefined);
    onChange({ holidays: result.holidays, draft: '' });
  };

  return (
    <GroupFieldset
      legend="휴일 목록"
      description="날짜를 고른 뒤 ‘휴일 추가’를 눌러야 목록에 들어가요."
      error={error ?? draftError}
      errorId={`${idBase}-holidays-error`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          name="holidays"
          type="date"
          aria-label="추가할 휴일 날짜"
          className="w-auto min-w-0 flex-1 sm:max-w-56"
          aria-invalid={error || draftError ? true : undefined}
          value={draft}
          onChange={(event) => {
            onChange({ draft: event.target.value });
            setDraftError(undefined);
          }}
          onKeyDown={(event) => {
            // 날짜 칸에서 Enter는 저장이 아니라 휴일 추가로 쓴다
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
        />
        <Button size="sm" variant="soft" onClick={add}>
          <Plus aria-hidden="true" />
          휴일 추가
        </Button>
      </div>

      {holidays.length === 0 ? (
        <p className="text-label text-muted-foreground">
          등록된 휴일이 없어요.
        </p>
      ) : (
        <ul aria-label="등록된 휴일" className="grid gap-1 sm:grid-cols-2">
          {holidays.map((date) => (
            <li
              key={date}
              className="flex min-h-11 items-center gap-2 rounded-field border border-input pl-3.5 text-label"
            >
              <span className="flex-1 tabular-nums">{date}</span>
              <Button
                size="icon"
                variant="quiet"
                aria-label={`${date} 휴일 삭제`}
                onClick={() =>
                  onChange({ holidays: holidays.filter((d) => d !== date) })
                }
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </GroupFieldset>
  );
}
