import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';
import type { ReviewPreview } from '../hooks/use-estimate-preview';

/**
 * 02 아래 바의 상태 줄. 파일 준비 상태를 보이다가, 모두 준비됐는데 이대로 받으면 운영자 확인으로 가면 그 안내로 바꾼다.
 * 제목은 화면 문구, 설명은 서버 문구(reviewNotice)만 쓴다. 검토 대상 파일은 파일 탭이 따로 표시한다.
 * 견적 받기를 눌렀는데 판정을 못 받았으면(checkFailed) 한 번 더 누르면 받는다고 알린다
 */
export function FinalizeStatus({
  summary,
  review,
  checkFailed = false,
}: Readonly<{
  summary: { allReady: boolean; text: string };
  review: ReviewPreview | null;
  checkFailed?: boolean;
}>) {
  return (
    <div role="status" className={cn(review && 'lg:max-w-md')}>
      {review ? (
        <div className="grid gap-0.5 rounded-card bg-warning-bg px-3 py-2">
          <p className="text-label font-semibold text-warning">
            이대로 받으면 운영자 확인이 필요해요
          </p>
          {review.notice && (
            <p className="text-caption text-foreground">
              <Sentences text={review.notice} />
            </p>
          )}
        </div>
      ) : checkFailed ? (
        <p className="text-label text-warning">
          <Sentences text="확인하지 못했어요. 한 번 더 누르면 바로 받아요." />
        </p>
      ) : (
        <p
          className={cn(
            'text-label',
            summary.allReady ? 'text-success' : 'text-warning',
          )}
        >
          {summary.text}
        </p>
      )}
    </div>
  );
}
