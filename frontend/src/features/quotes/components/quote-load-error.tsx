import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';

/** 견적을 불러오지 못함 (05 견적서 · 05-3 주문 확정). 없는 견적이면 내 견적으로, 그 밖은 다시 시도 */
export function QuoteLoadError({
  message,
  notFound,
  onRetry,
}: {
  message: string;
  notFound: boolean;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="grid justify-items-start gap-3 py-12">
      <p className="text-body">{message}</p>
      {notFound ? (
        <Link href="/quotes" className={buttonVariants()}>
          내 견적 보기
        </Link>
      ) : (
        <Button onClick={onRetry}>다시 시도</Button>
      )}
    </div>
  );
}
