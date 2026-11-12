import { useId, type ReactNode } from 'react';
import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';

/**
 * 모델 자리 가운데 카드 (와이어프레임 GenQueue · GenProgress의 진행 카드). 그림이 있으면(media) 왼쪽에 두고,
 * 좁은 화면에서는 위로 쌓는다. 02 미리보기(h2) 안에 들어가 제목은 h3이다.
 * 휴대폰에서는 모델 카드 안에 테두리 · 여백이 두 번 들어가지 않게 틀 없이 꽉 채운다.
 * 단계 목록이 없는 카드(실패)는 centered로 제목 · 글을 가운데에 모은다
 */
export function JobCard({
  title,
  centered = false,
  media,
  children,
}: Readonly<{
  title: string;
  centered?: boolean;
  media?: ReactNode;
  children: ReactNode;
}>) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        // 모델 칸 가운데 작은 카드. 글이 작은 단계 목록에 맞춰 여백 · 폭을 줄인다
        'mx-auto grid w-full gap-5 sm:rounded-card sm:border sm:border-border sm:bg-card sm:p-5',
        media
          ? 'max-w-xl sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)] sm:items-start'
          : 'max-w-xs',
      )}
    >
      {media}
      <div
        className={cn('grid content-start gap-3.5', centered && 'text-center')}
      >
        <h3 id={titleId} className="text-body font-semibold">
          {title}
        </h3>
        {children}
      </div>
    </section>
  );
}

/**
 * 카드 아래 버튼 줄. 실패 문구는 버튼 위에 둔다. centered면 카드처럼 가운데에 모은다.
 * align end: 진행 중 카드의 '그만 만들기'처럼 끝내는 행동은 오른쪽 끝에 둔다
 */
export function JobCardActions({
  error,
  centered = false,
  align = 'start',
  children,
}: Readonly<{
  error?: string | null;
  centered?: boolean;
  align?: 'start' | 'end';
  children: ReactNode;
}>) {
  return (
    <div
      className={cn(
        'grid gap-2',
        centered && 'text-center',
        align === 'end' && 'text-right',
      )}
    >
      {error && (
        <p role="alert" className="text-label text-danger">
          <Sentences text={error} />
        </p>
      )}
      <div
        className={cn(
          'flex flex-wrap gap-2',
          centered && 'justify-center',
          align === 'end' && 'justify-end',
        )}
      >
        {children}
      </div>
    </div>
  );
}
