import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';

/**
 * 조용한 재조회가 실패해 보이는 내용이 최신이 아닐 수 있음을 알린다. 보이던 내용은 그대로 둔다.
 * 다시 할 수 있는 오류라 빨간 문구와 그 옆 옅은 파란 작은 버튼이다(docs/ui-rules.md 2.3). message는 무엇이 달라졌을 수 있는지까지 적는다.
 */
export function RefreshFailedNotice({
  message,
  onRefresh,
}: Readonly<{
  message: string;
  onRefresh: () => void;
}>) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-danger"
    >
      <p className="min-w-0">
        <Sentences text={message} />
      </p>
      <Button variant="soft" size="sm" onClick={onRefresh}>
        다시 확인하기
      </Button>
    </div>
  );
}
