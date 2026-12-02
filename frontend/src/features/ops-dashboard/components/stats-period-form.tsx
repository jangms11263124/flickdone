'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  DASHBOARD_PATH,
  statsRangeError,
  type StatsRange,
} from '../utils/stats-range';

type Props = {
  /** 지금 조회한 기간(주소의 값). 바뀌면 이 폼을 새로 그려 입력 칸을 맞춘다 */
  range: StatsRange;
  onSubmit: (range: StatsRange) => void;
};

/**
 * 기간 조회 조건 (시작일 · 종료일, KST). 비워 두면 이번 달 1일 ~ 오늘이다.
 * 입력 중인 값이 서버가 거절할 기간이면 이유를 보이고 조회를 막는다
 */
export function StatsPeriodForm({ range, onSubmit }: Readonly<Props>) {
  const [draft, setDraft] = useState(range);
  const error = statsRangeError(draft);
  const custom = Boolean(range.from || range.to);

  return (
    <form
      role="search"
      aria-label="조회 기간"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!error) onSubmit(draft);
      }}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Field label="시작일" description="비우면 이번 달 1일">
          <Input
            type="date"
            value={draft.from}
            onChange={(event) =>
              setDraft((current) => ({ ...current, from: event.target.value }))
            }
          />
        </Field>
        <Field label="종료일" description="비우면 오늘">
          <Input
            type="date"
            value={draft.to}
            onChange={(event) =>
              setDraft((current) => ({ ...current, to: event.target.value }))
            }
          />
        </Field>
      </div>
      {error && (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {custom && (
          <Link
            href={DASHBOARD_PATH}
            className={buttonVariants({ variant: 'quiet' })}
          >
            이번 달로
          </Link>
        )}
        <Button type="submit" disabled={Boolean(error)}>
          조회
        </Button>
      </div>
    </form>
  );
}
