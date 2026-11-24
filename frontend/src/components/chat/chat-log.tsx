'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

type ChatLogProps = {
  /** 대화 이름 (화면 읽기 프로그램용) */
  label: string;
  /** 대화 위에 늘 있는 안내 (인사 · 최근 견적). 새 메시지가 아니라 화면 읽기 프로그램이 따로 알리지 않는다 */
  intro?: ReactNode;
  /** 바뀌면 맨 아래로 내린다 (보통 메시지 수) */
  scrollKey?: unknown;
  /** 옵션 목록처럼 바깥 칸이 스크롤을 맡으면 끈다. */
  scrollable?: boolean;
  children: ReactNode;
  className?: string;
};

/**
 * 대화 목록 (와이어프레임 v1.1 02 AI 대화 탭). 글이 적으면 아래에 붙고, 넘치면 칸 안에서 스크롤한다.
 * 메시지 칸은 role="log"라 새로 붙은 메시지를 화면 읽기 프로그램이 읽는다. 늦게 불러오는 안내가 메시지처럼 읽히지 않게 intro는 그 밖에 둔다
 */
export function ChatLog({
  label,
  intro,
  scrollKey,
  scrollable = true,
  children,
  className,
}: Readonly<ChatLogProps>) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!scrollable) return;
    const node = ref.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [scrollKey, scrollable]);

  return (
    <section
      ref={ref}
      aria-label={`${label} ${scrollable ? '스크롤' : '기록'}`}
      tabIndex={scrollable ? 0 : undefined} // NOSONAR: 스크롤 영역은 키보드로 들어가 내려 볼 수 있어야 한다(axe scrollable-region-focusable)
      className={cn(
        'flex flex-col',
        scrollable && 'min-h-0 overflow-y-auto',
        className,
      )}
    >
      <div className="grid gap-3">
        {intro}
        {/* 알림 영역은 처음부터 있어야 새 메시지를 읽는다. 비어 있으면 틈을 만들지 않게 없앤 것처럼 둔다 */}
        <div role="log" aria-label={label} className="grid gap-3 empty:-mt-3">
          {children}
        </div>
      </div>
    </section>
  );
}
