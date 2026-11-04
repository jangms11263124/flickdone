'use client';

import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type TabItem<T extends string> = {
  value: T;
  label: ReactNode;
};

type TabListProps<T extends string> = {
  /** 탭과 패널 id의 앞부분. 패널에는 tabPanelProps(id, value)를 붙인다 */
  id: string;
  /** 탭 묶음 이름 (화면 읽기 프로그램용) */
  label: string;
  tabs: readonly TabItem<T>[];
  value: T;
  onValueChange: (value: T) => void;
  className?: string;
};

const tabId = (id: string, value: string) => `${id}-tab-${value}`;
const panelId = (id: string, value: string) => `${id}-panel-${value}`;

/**
 * 칸을 반씩 나눈 탭 (와이어프레임 v1.1 02 'AI 대화 / 제작 조건'). 고른 탭은 굵은 글씨 · 파란 밑줄로 색 말고도 구분한다.
 * 키보드: 왼쪽 · 오른쪽 화살표, Home · End로 옮기면 바로 그 탭을 보여 준다(WAI-ARIA 탭 · 자동 선택)
 */
export function TabList<T extends string>({
  id,
  label,
  tabs,
  value,
  onValueChange,
  className,
}: Readonly<TabListProps<T>>) {
  const refs = useRef(new Map<T, HTMLButtonElement>());

  const move = (event: KeyboardEvent, index: number) => {
    const last = tabs.length - 1;
    const next = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[next].value;
    onValueChange(target);
    refs.current.get(target)?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn('flex border-b border-border', className)}
    >
      {tabs.map((tab, index) => {
        const selected = tab.value === value;
        return (
          <button
            key={tab.value}
            ref={(node) => {
              if (node) refs.current.set(tab.value, node);
              else refs.current.delete(tab.value);
            }}
            type="button"
            role="tab"
            id={tabId(id, tab.value)}
            aria-selected={selected}
            aria-controls={panelId(id, tab.value)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onValueChange(tab.value)}
            onKeyDown={(event) => move(event, index)}
            className={cn(
              '-mb-px flex min-h-12 flex-1 items-center justify-center gap-1.5 border-b-2 px-3 text-label transition-colors',
              selected
                ? 'border-primary font-semibold text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

/** TabList와 짝이 되는 패널 속성. 고르지 않은 패널은 hidden으로 숨긴다 */
export function tabPanelProps(id: string, value: string, selected: boolean) {
  return {
    role: 'tabpanel',
    id: panelId(id, value),
    'aria-labelledby': tabId(id, value),
    hidden: !selected,
  } as const;
}
