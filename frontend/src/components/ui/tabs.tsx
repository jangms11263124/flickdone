'use client';

import {
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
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
  /** 탭을 눌렀다(마우스 · 손가락 · Enter · Space). 화살표로 옮길 때는 부르지 않는다. 마우스면 event.detail이 1 이상이다 */
  onTabClick?: (value: T, event: MouseEvent<HTMLButtonElement>) => void;
  className?: string;
};

const tabId = (id: string, value: string) => `${id}-tab-${value}`;
const panelId = (id: string, value: string) => `${id}-panel-${value}`;

/**
 * 칸을 반씩 나눈 탭 (와이어프레임 v1.1 02 'AI 대화 / 제작 조건'). 알약 전환 버튼으로 두고, 고른 탭은 옅은 파란 바탕 · 굵은 파란 글씨로
 * 색 말고도 굵기로 구분한다. 누르는 영역은 44px (docs/ui-rules.md 2.4 · 2.13).
 * 키보드: 왼쪽 · 오른쪽 화살표, Home · End로 옮기면 바로 그 탭을 보여 준다(WAI-ARIA 탭 · 자동 선택)
 */
export function TabList<T extends string>({
  id,
  label,
  tabs,
  value,
  onValueChange,
  onTabClick,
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
      // 둘 중 하나로 화면을 바꾸는 곳이라 알약 전환 버튼으로 둔다. 고른 쪽은 옅은 파란 바탕 · 파란 글자 (docs/ui-rules.md 2.13)
      className={cn(
        'mx-3 mt-3 flex gap-1 rounded-button bg-secondary p-1',
        className,
      )}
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
            onClick={(event) => {
              onValueChange(tab.value);
              onTabClick?.(tab.value, event);
            }}
            onKeyDown={(event) => move(event, index)}
            className={cn(
              'flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-button px-3 text-label transition-colors',
              selected
                ? 'bg-accent font-semibold text-accent-foreground'
                : 'text-muted-foreground hover:text-foreground',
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
