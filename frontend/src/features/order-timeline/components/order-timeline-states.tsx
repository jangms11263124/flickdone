import { Button } from '@/components/ui/button';

export const TIMELINE_LOADING_MESSAGE = '상태 이력을 불러오는 중이에요.';

export function TimelineLoading() {
  return (
    <p aria-hidden="true" className="py-10 text-center text-muted-foreground">
      {TIMELINE_LOADING_MESSAGE}
    </p>
  );
}

/** 같은 주문으로 다시 부른다. 카드 가운데 실패라 테두리 버튼이다 (docs/ui-rules.md 2.3) */
export function TimelineLoadError({
  onRetry,
}: Readonly<{ onRetry: () => void }>) {
  return (
    <div role="alert" className="grid justify-items-center gap-4 py-10">
      <p>상태 이력을 불러오지 못했어요</p>
      <Button onClick={onRetry}>다시 시도</Button>
    </div>
  );
}

/** 이벤트가 하나도 없을 때. 본문 자리를 대신하는 안내라 상자 없이 가운데에 둔다 (docs/ui-rules.md 3.4) */
export function TimelineEmpty() {
  return (
    <div className="grid justify-items-center gap-2 py-12 text-center">
      <p className="text-title font-semibold">아직 기록된 상태 변경이 없어요</p>
      <p className="text-label text-muted-foreground">
        주문 상태가 바뀌면 시각과 함께 여기에 쌓여요
      </p>
    </div>
  );
}
