import type { ReactNode } from 'react';
import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';

/**
 * 주문을 불러오지 못함 (07). 본문 자리를 이 안내가 대신하므로 상자 없이 가운데에 둔다(docs/ui-rules.md 3.4).
 * 배치는 05 불러오기 실패(quote-load-error.tsx)와 같고, 제목 위 아이콘은 정하지 않아(9.3) 두지 않는다.
 * 남의 주문도 없는 주문과 같은 404라 "찾을 수 없어요"로 안내한다 (docs/api.md 11장)
 */
export function OrderLoadError({
  notFound,
  onRetry,
}: {
  notFound: boolean;
  onRetry: () => void;
}) {
  return notFound ? (
    <Notice
      title="주문을 찾을 수 없어요"
      description="주소를 확인해주세요"
      action={
        <Link href="/orders" className={buttonVariants()}>
          내 주문 보기
        </Link>
      }
    />
  ) : (
    <Notice
      title="주문을 불러오지 못했어요"
      description="잠시 후 다시 시도해주세요"
      action={<Button onClick={onRetry}>다시 시도</Button>}
      secondary={
        <Link
          href="/orders"
          className="text-label text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
        >
          내 주문 보기
        </Link>
      }
    />
  );
}

function Notice({
  title,
  description,
  action,
  secondary,
}: Readonly<{
  title: string;
  description: string;
  action: ReactNode;
  secondary?: ReactNode;
}>) {
  return (
    <section
      role="alert"
      className="mx-auto grid w-full max-w-sm justify-items-center py-16 text-center md:py-24"
    >
      <h2 className="text-title font-semibold text-balance">{title}</h2>
      <p className="mt-1.5 text-label text-balance text-muted-foreground">
        {description}
      </p>
      <div className="mt-6 grid justify-items-center gap-3">
        {action}
        {secondary}
      </div>
    </section>
  );
}
