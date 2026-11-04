import { Button } from '@/components/ui/button';

export const TIMELINE_LOADING_MESSAGE = '상태 이력을 불러오는 중이에요.';

export function TimelineLoading() {
  return (
    <p aria-hidden="true" className="py-10 text-center text-muted-foreground">
      {TIMELINE_LOADING_MESSAGE}
    </p>
  );
}

/** 같은 주문으로 다시 부른다 */
export function TimelineLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="grid justify-items-center gap-4 py-10">
      <p>상태 이력을 불러오지 못했어요.</p>
      <Button onClick={onRetry}>다시 시도</Button>
    </div>
  );
}

/** 이벤트가 하나도 없을 때. 접수 이벤트가 늘 첫 줄이라 정상 주문에서는 보이지 않는다. */
export function TimelineEmpty() {
  return (
    <div className="grid justify-items-center gap-2 rounded-card border border-border px-4 py-12 text-center">
      <p className="text-title font-bold">아직 기록된 상태 변경이 없어요</p>
      <p className="text-body text-muted-foreground">
        주문 상태가 바뀌면 시각과 함께 여기에 쌓여요
      </p>
    </div>
  );
}
