'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { ORDER_SEARCH_MAX_LENGTH } from '../utils/history-url';

// 상태 칸의 '전체'. 선택 상자 항목은 빈 값을 쓸 수 없어 따로 두고, 조회할 때는 조건 없음('')으로 바꾼다.
// 상태 값(대문자 영문)과 겹치지 않게 소문자로 둔다
const ALL_STATUS = 'all';

/** 폼에서 고른 값. 빈 칸은 '' (조건 없음) */
export type HistoryFilterValues = {
  status: string;
  from: string;
  to: string;
  q: string;
};

type StatusOption = { value: string; label: string };

type HistoryFilterFormProps = {
  /** 폼 이름 (예: '주문 조회 조건') */
  label: string;
  statusOptions: readonly StatusOption[];
  /**
   * 지금 주소의 조건. 기간 · 검색 칸은 이 값으로 시작하고, 주소에서 바뀌면(뒤로 가기 · 필터 초기화) 부모가 key로 다시 만든다.
   * 상태는 폼 안에서 주소와 맞추어, 상태를 고르는 동안 폼이 다시 만들어지지 않는다(포커스 · 펼침 유지)
   */
  values: Partial<HistoryFilterValues>;
  /** 주문 탭만: 기간 · 주문번호 · 파일 이름 검색 (GET /orders의 from · to · q. 견적 목록은 상태만 고른다) */
  withPeriodAndSearch?: boolean;
  onSearch: (values: HistoryFilterValues) => void;
};

/** 기간 한 마디: 둘 다면 '2026-10-01 ~ 2026-10-31', 한쪽만이면 '2026-10-01부터' · '2026-10-31까지' */
function periodText(from: string | undefined, to: string | undefined) {
  if (from && to) return `${from} ~ ${to}`;
  if (from) return `${from}부터`;
  if (to) return `${to}까지`;
  return undefined;
}

/**
 * 건 조건 한 줄 (예: '결제 대기 · 2026-10-01부터 · 검색어 gear'). 결과 없음 안내가 쓴다.
 * 보일 조건이 없으면(모르는 상태 값만 있음 등) undefined
 */
export function activeFilterSummary(
  values: Partial<HistoryFilterValues>,
  statusOptions: readonly StatusOption[],
) {
  const status = statusOptions.find(
    (option) => option.value === values.status,
  )?.label;
  const parts = [
    status,
    periodText(values.from, values.to),
    values.q && `검색어 ${values.q}`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/** 휴대폰의 접힌 조회 조건에 보일 지금 조건 한 줄. 조건이 없으면 '전체' */
function filterSummary(
  values: Partial<HistoryFilterValues>,
  statusOptions: readonly StatusOption[],
) {
  return activeFilterSummary(values, statusOptions) ?? '전체';
}

/**
 * 08 목록 위 조회 조건 (와이어프레임 08: 상태 · 기간 시작 · 기간 종료 · 검색 · 조회).
 * 상태는 고르면 바로 목록에 반영하고, 기간 · 검색은 조회를 눌러 반영한다. 조건은 주소에 담아 1쪽부터 다시 본다.
 * 기간은 시작일이 종료일보다 늦으면 막는다. 휴대폰(md 미만)에서 기간 · 검색이 있는 폼은 접어 두고 지금 조건만 한 줄로 보이며,
 * 조회를 누르면 다시 접는다(상태만 고를 때는 펼친 채 두어 기간도 이어 고른다)
 */
export function HistoryFilterForm({
  label,
  statusOptions,
  values,
  withPeriodAndSearch = false,
  onSearch,
}: Readonly<HistoryFilterFormProps>) {
  const [periodError, setPeriodError] = useState(false);
  const [open, setOpen] = useState(false);
  // 상태는 고른 값을 바로 보이고, 주소의 상태가 바뀌면(뒤로 가기 등) 그 값으로 맞춘다. 렌더 중에 앞 값과 비교한다
  const [status, setStatus] = useState(values.status ?? '');
  const [urlStatus, setUrlStatus] = useState(values.status);
  if (urlStatus !== values.status) {
    setUrlStatus(values.status);
    setStatus(values.status ?? '');
  }
  const formRef = useRef<HTMLFormElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  // 목록에서 고른 상태로 조회하다 기간이 거꾸로였는지. 열린 목록은 포커스를 안에 가두고 닫히며 상태 칸으로 돌려보내,
  // 기간 종료로 옮기는 것은 목록이 닫힐 때 한다
  const periodFocusOnCloseRef = useRef(false);
  const periodErrorId = useId();
  const panelId = useId();

  // 고른 상태와 폼의 기간 · 검색 칸 값으로 조회한다. 기간이 거꾸로면 막고 기간 종료로 포커스를 옮긴다. 반영했으면 true.
  // 상태는 폼에서 읽지 않고 넘겨받는다. 선택 상자가 폼에 남기는 숨은 값은 고른 뒤에 늦게 바뀐다
  const search = (form: HTMLFormElement, nextStatus: string) => {
    const data = new FormData(form);
    const text = (name: Exclude<keyof HistoryFilterValues, 'status'>) => {
      const value = data.get(name);
      return typeof value === 'string' ? value.trim() : '';
    };
    const next = {
      status: nextStatus,
      from: text('from'),
      to: text('to'),
      q: text('q'),
    };
    if (next.from && next.to && next.from > next.to) {
      // 오류 문구 · aria-invalid를 먼저 그려야 포커스를 옮길 때 함께 읽힌다
      flushSync(() => setPeriodError(true));
      toRef.current?.focus();
      return false;
    }
    setPeriodError(false);
    onSearch(next);
    return true;
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (search(event.currentTarget, status)) setOpen(false);
  };

  const statusField = (
    <Field
      label="상태"
      className={withPeriodAndSearch ? 'col-span-2 md:col-span-1' : undefined}
    >
      <Select
        value={status || ALL_STATUS}
        // 고르면 바로 반영한다. 기간 · 검색 칸에 쓴 값도 함께 담는다
        onValueChange={(value) => {
          const nextStatus = value === ALL_STATUS ? '' : value;
          setStatus(nextStatus);
          if (formRef.current && !search(formRef.current, nextStatus)) {
            periodFocusOnCloseRef.current = true;
          }
        }}
        // 닫힌 칸에서 글자로 고르다 막힌 것은 그 자리에서 옮겼으니, 다음에 열 때 지운다
        onOpenChange={(opened) => {
          if (opened) periodFocusOnCloseRef.current = false;
        }}
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent
          onCloseAutoFocus={(event) => {
            if (!periodFocusOnCloseRef.current) return;
            periodFocusOnCloseRef.current = false;
            event.preventDefault();
            toRef.current?.focus();
          }}
        >
          <SelectItem value={ALL_STATUS}>전체</SelectItem>
          {statusOptions.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );

  if (!withPeriodAndSearch) {
    return (
      <form
        ref={formRef}
        role="search"
        aria-label={label}
        noValidate
        onSubmit={submit}
        className="sm:w-48"
      >
        {statusField}
      </form>
    );
  }

  return (
    <form
      ref={formRef}
      role="search"
      aria-label={label}
      noValidate
      onSubmit={submit}
      className="grid gap-2"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((now) => !now)}
        className="flex min-h-12 items-center justify-between gap-3 rounded-card border border-border bg-card px-4 text-left text-body transition-colors hover:bg-secondary md:hidden"
      >
        <span className="flex min-w-0 gap-2">
          <span className="shrink-0 font-semibold">조회 조건</span>
          <span className="truncate text-muted-foreground tabular-nums">
            {filterSummary(values, statusOptions)}
          </span>
        </span>
        <span className="shrink-0 text-label text-muted-foreground">
          {open ? '접기' : '펼치기'}
        </span>
      </button>
      <div
        id={panelId}
        className={cn(
          'grid grid-cols-2 gap-3 md:grid-cols-[10rem_11rem_11rem_minmax(0,1fr)_auto] md:items-end',
          !open && 'max-md:hidden',
        )}
      >
        {statusField}
        <Field label="기간 시작">
          <Input type="date" name="from" defaultValue={values.from} />
        </Field>
        <Field label="기간 종료">
          <Input
            ref={toRef}
            type="date"
            name="to"
            defaultValue={values.to}
            aria-invalid={periodError || undefined}
            aria-describedby={periodError ? periodErrorId : undefined}
          />
        </Field>
        <Field label="검색" className="col-span-2 md:col-span-1">
          <Input
            type="search"
            name="q"
            placeholder="주문번호 · 파일명"
            enterKeyHint="search"
            maxLength={ORDER_SEARCH_MAX_LENGTH}
            defaultValue={values.q}
          />
        </Field>
        <Button type="submit" className="col-span-2 md:col-span-1">
          조회
        </Button>
      </div>
      {/* 오류는 줄 아래에 두어 조회 버튼과 입력 칸의 높이가 어긋나지 않게 한다. 기간 종료 칸에 연결돼 읽힌다 */}
      {periodError && (
        <p
          id={periodErrorId}
          className={cn('text-label text-danger', !open && 'max-md:hidden')}
        >
          기간 종료는 시작일 이후로 골라주세요.
        </p>
      )}
    </form>
  );
}
