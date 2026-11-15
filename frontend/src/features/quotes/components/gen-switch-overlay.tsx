import { Button } from '@/components/ui/button';

/**
 * 확정하지 않은 말로 만드는 모델이 있는데 다른 파일 칩을 보는 동안 AI 대화 칸 전체를 덮는 안내 (4차 QA 2번).
 * 올린 파일을 말로 고치는 기능은 없고 말로 만들기는 1개까지라, 그 칩을 골라야 대화를 잇는다.
 * 견적 시작 화면(QuoteStart)과 모델 준비(QuoteEdit)가 같이 쓴다
 */
export function GenSwitchOverlay({
  name,
  onView,
}: Readonly<{
  /** 말로 만드는 칩 이름 (예: '강아지') */
  name: string;
  /** 그 칩을 골라 대화를 다시 연다 */
  onView: () => void;
}>) {
  return (
    <>
      <div className="grid gap-1.5">
        <p className="text-body font-semibold">
          다른 파일을 보는 동안은 대화할 수 없어요
        </p>
        <p className="text-label text-muted-foreground">
          대화로 만드는 모델을 고르면 이어서 대화할 수 있어요
        </p>
      </div>
      <Button variant="secondary" onClick={onView}>
        {name} 보기
      </Button>
    </>
  );
}
