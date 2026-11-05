import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';

/**
 * 다시 할 수 있는 오류(02 재질 · 후처리 목록 실패, 02 견적 만들기 실패, 05-2 재질 목록 실패).
 * 빨간 상자 없이 빨간 문구와 그 옆 옅은 파랑 작은 버튼을 둔다. 파일 카드 아랫줄과 같은 모양이다:
 * 좁으면 문구가 먼저 줄을 바꾸고, 그래도 모자라면 버튼만 아래로 내린다 (docs/ui-rules.md 2.3 · 7.1).
 * 알리기만 하는 오류(로그인 실패 · 저장 실패)는 빨간 상자(bg-danger-bg)로 둔다
 */
export function RetryAlert({
  message,
  actionLabel,
  onRetry,
}: Readonly<{
  message: string;
  actionLabel: string;
  onRetry: () => void;
}>) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="min-w-0 grow basis-40 text-label text-danger">
        <Sentences text={message} />
      </p>
      <Button variant="soft" size="sm" className="ml-auto" onClick={onRetry}>
        {actionLabel}
      </Button>
    </div>
  );
}
