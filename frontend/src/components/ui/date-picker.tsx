'use client';

import * as React from 'react';
import { Popover } from 'radix-ui';
import {
  CalendarDays,
  ChevronDownIcon,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { controlClassName, useFieldControl } from './field';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** YYYY-MM-DD ↔ 연 · 월(0부터) · 일. 이 기기 시간대의 날짜로 다룬다 */
function parseDay(value: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]) - 1, d: Number(match[3]) };
}
function formatDay(y: number, m: number, d: number) {
  const date = new Date(y, m, d);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** 그 달에서 고를 수 있는 첫날 (min이 그 달 안이면 min) */
function firstSelectable(y: number, m: number, min?: string) {
  const first = formatDay(y, m, 1);
  return min && min > first ? min : first;
}

/** 칸에 보이는 날짜: 2026. 11. 20. (금) */
export function displayDay(value: string) {
  const day = parseDay(value);
  if (!day) return value;
  const weekday = WEEKDAYS[new Date(day.y, day.m, day.d).getDay()];
  return `${day.y}. ${day.m + 1}. ${day.d}. (${weekday})`;
}

type DatePickerProps = {
  /** 고른 날 (YYYY-MM-DD). 없으면 null */
  value: string | null;
  onValueChange: (value: string | null) => void;
  /** 고를 수 있는 첫날 (YYYY-MM-DD). 앞날은 흐리게 두고 누를 수 없다 */
  min?: string;
  placeholder?: string;
  /** 달력 아래 '비우기'. 비워도 되는 칸(희망 수령일)만 둔다 */
  clearLabel?: string;
  disabled?: boolean;
  className?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  id?: string;
};

/**
 * 날짜 고르기. 열기 칸은 다른 선택 상자(Select)와 같은 모양이고, 달력도 같은 떠 있는 상자(테두리 · 그림자 · 6px 아래)로 연다.
 * 브라우저 기본 날짜 칸은 운영체제 달력이라 다른 드롭다운과 모양이 달랐다.
 * 화살표 키로 날을 옮기고 Enter · Space로 고른다. Field 안이면 id · 설명 연결을 받는다
 */
export function DatePicker({
  value,
  onValueChange,
  min,
  placeholder = '날짜 고르기',
  clearLabel,
  disabled = false,
  className,
  ...rest
}: Readonly<DatePickerProps>) {
  const controlProps = useFieldControl(rest);
  const [open, setOpen] = React.useState(false);
  const today = new Date();
  // 달력을 열 때 키보드가 머무는 날: 고른 날, 없거나 고를 수 없는 날(지난 희망 수령일)이면 고를 수 있는 첫날, 그것도 없으면 오늘
  const chosen = value && (!min || value >= min) ? value : null;
  const start = parseDay(chosen ?? min ?? '') ?? {
    y: today.getFullYear(),
    m: today.getMonth(),
    d: today.getDate(),
  };
  const [month, setMonth] = React.useState({ y: start.y, m: start.m });
  const [focusDay, setFocusDay] = React.useState(
    formatDay(start.y, start.m, start.d),
  );
  const grid = React.useRef<HTMLFieldSetElement>(null);

  const openChange = (next: boolean) => {
    if (next) {
      setMonth({ y: start.y, m: start.m });
      setFocusDay(formatDay(start.y, start.m, start.d));
    }
    setOpen(next);
  };
  const pick = (day: string) => {
    onValueChange(day);
    setOpen(false);
  };
  // 달을 넘기면 키보드가 머무는 날도 그 달에서 고를 수 있는 첫날로 옮긴다(넘긴 달에 Tab으로 들어갈 칸이 없게 되지 않게)
  const shiftMonth = (delta: number) => {
    const date = new Date(month.y, month.m + delta, 1);
    const next = { y: date.getFullYear(), m: date.getMonth() };
    setMonth(next);
    setFocusDay(firstSelectable(next.y, next.m, min));
  };

  const first = new Date(month.y, month.m, 1);
  const lead = first.getDay();
  const days = new Date(month.y, month.m + 1, 0).getDate();
  // 1일 앞 빈칸은 그 칸의 요일 이름을 key로 쓴다(한 달 안에서 겹치지 않는다)
  const blanks = WEEKDAYS.slice(0, lead);
  const cells = Array.from({ length: days }, (_, i) =>
    formatDay(month.y, month.m, i + 1),
  );
  const todayKey = formatDay(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const minMonth = min ? parseDay(min) : null;
  const atMinMonth =
    minMonth !== null && month.y === minMonth.y && month.m === minMonth.m;

  // 화살표 키로 날을 옮긴다. 달을 넘으면 그 달로 넘긴다. 달력 칸에서 포커스를 받는 것은 날 버튼뿐이라 버튼마다 단다
  const onGridKeyDown = (event: React.KeyboardEvent) => {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[
      event.key
    ];
    if (delta === undefined) return;
    event.preventDefault();
    const day = parseDay(focusDay);
    if (!day) return;
    const next = formatDay(day.y, day.m, day.d + delta);
    if (min && next < min) return;
    const parsed = parseDay(next)!;
    setMonth({ y: parsed.y, m: parsed.m });
    setFocusDay(next);
    requestAnimationFrame(() =>
      grid.current
        ?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)
        ?.focus(),
    );
  };

  return (
    <Popover.Root open={open} onOpenChange={openChange}>
      <Popover.Trigger asChild disabled={disabled}>
        <button
          type="button"
          {...controlProps}
          data-open={open ? '' : undefined}
          className={cn(
            controlClassName,
            'group flex cursor-pointer items-center gap-2 text-left data-open:border-primary',
            !value && 'text-muted-foreground',
            className,
          )}
        >
          <CalendarDays
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate tabular-nums">
            {value ? displayDay(value) : placeholder}
          </span>
          <ChevronDownIcon
            className="size-4 shrink-0 text-muted-foreground transition-transform group-data-open:rotate-180"
            aria-hidden="true"
          />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={16}
          aria-label="날짜 고르기"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            grid.current
              ?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]`)
              ?.focus();
          }}
          className="z-50 w-72 rounded-card border border-border bg-popover p-3 text-popover-foreground shadow-dialog data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div className="mb-2 flex items-center justify-between">
            <Button
              variant="quiet"
              size="icon-sm"
              aria-label="이전 달"
              disabled={atMinMonth}
              onClick={() => shiftMonth(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <p
              aria-live="polite"
              className="text-label font-semibold tabular-nums"
            >
              {month.y}년 {month.m + 1}월
            </p>
            <Button
              variant="quiet"
              size="icon-sm"
              aria-label="다음 달"
              onClick={() => shiftMonth(1)}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
          {/* fieldset은 이름 묶음만 맡고 칸 배치는 안쪽 div에 둔다. WebKit은 grid를 건 fieldset 아래에 빈 공간을 남겼다(WebKit 311249, 2026-04 수정) */}
          <fieldset
            ref={grid}
            aria-label={`${month.y}년 ${month.m + 1}월`}
            className="min-w-0"
          >
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {WEEKDAYS.map((name) => (
                <span
                  key={name}
                  aria-hidden="true"
                  className="py-1 text-caption text-muted-foreground"
                >
                  {name}
                </span>
              ))}
              {blanks.map((name) => (
                <span key={`blank-${name}`} aria-hidden="true" />
              ))}
              {cells.map((day) => (
                <button
                  key={day}
                  type="button"
                  data-day={day}
                  tabIndex={day === focusDay ? 0 : -1}
                  disabled={min !== undefined && day < min}
                  aria-pressed={day === value}
                  aria-label={displayDay(day)}
                  onClick={() => pick(day)}
                  onFocus={() => setFocusDay(day)}
                  onKeyDown={onGridKeyDown}
                  className={cn(
                    'grid h-9 place-items-center rounded-button text-label tabular-nums transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:text-muted-foreground/40 disabled:hover:bg-transparent',
                    day === todayKey && 'font-semibold text-accent-foreground',
                    day === value &&
                      'bg-primary font-semibold text-primary-foreground hover:bg-primary-hover',
                  )}
                >
                  {Number(day.slice(8))}
                </button>
              ))}
            </div>
          </fieldset>
          {clearLabel && value && (
            <div className="mt-2 flex justify-end border-t border-border pt-2">
              <Button
                variant="quiet"
                size="sm"
                onClick={() => {
                  onValueChange(null);
                  setOpen(false);
                }}
              >
                {clearLabel}
              </Button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
