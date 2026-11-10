import type { ReactNode } from 'react';
import { Info, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** 고객이 보낸 글 (와이어프레임 v1.1 02 오른쪽 파란 말풍선). 줄바꿈은 쓴 그대로 보인다 */
export function ChatBubble({
  children,
  className,
}: Readonly<{ children: ReactNode; className?: string }>) {
  return (
    <div
      className={cn(
        'max-w-[84%] justify-self-end rounded-card rounded-br-badge border border-primary/40 bg-accent px-3.5 py-2.5 text-label whitespace-pre-wrap text-foreground',
        className,
      )}
    >
      <span className="sr-only">보낸 글: </span>
      {children}
    </div>
  );
}

type ChatCardProps = {
  /** 제목 앞 아이콘. 기본은 없다(AI 대화 탭에 반짝이가 이미 있어 카드마다 되풀이하지 않는다, docs/screens.md 5장 19번) */
  icon?: LucideIcon;
  title?: ReactNode;
  /** 제목 줄 오른쪽 (파일 이름 · 링크 등) */
  aside?: ReactNode;
  /** quiet: 바탕 · 테두리 없이 글만 (덧붙이는 안내) */
  tone?: 'default' | 'quiet';
  children?: ReactNode;
  className?: string;
};

/** AI가 보여 주는 카드 (와이어프레임 v1.1 02 인사 · 채운 조건 · 되물음). 제목 없이 본문만 써도 된다 */
export function ChatCard({
  icon,
  title,
  aside,
  tone = 'default',
  children,
  className,
}: Readonly<ChatCardProps>) {
  const Icon = icon;
  return (
    <div
      className={cn(
        // 칸(카드) 안에 또 테두리 카드를 겹치지 않는다. 기본은 바탕만 있는 말풍선, quiet는 틀 없는 글 (Impeccable nested-cards)
        'grid gap-2.5 text-label',
        tone === 'default' ? 'rounded-card bg-secondary p-4' : 'px-1 py-2',
        className,
      )}
    >
      {title && (
        <div className="flex items-center gap-2">
          {Icon && (
            <Icon
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          )}
          <p className="font-semibold text-foreground">{title}</p>
          {aside && <div className="ml-auto min-w-0">{aside}</div>}
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * 카드 안 작은 안내 (정보 아이콘 + 글). 카드 안에 상자를 겹치지 않게 위 구분선으로만 나눈다(Impeccable nested-cards).
 * 대화 카드 밖(칸 바탕 위)에 홀로 둘 때는 boxed로 옅은 바탕 상자에 담는다. 안내 앞 ⓘ는 둔다 (docs/ui-rules.md 3.2 · 5.2)
 */
export function ChatNote({
  children,
  className,
  boxed = false,
}: Readonly<{ children: ReactNode; className?: string; boxed?: boolean }>) {
  return (
    <p
      className={cn(
        'flex items-start gap-2 text-caption text-muted-foreground',
        boxed
          ? 'rounded-field bg-secondary px-3 py-2.5'
          : 'border-t border-border pt-2.5',
        className,
      )}
    >
      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}
