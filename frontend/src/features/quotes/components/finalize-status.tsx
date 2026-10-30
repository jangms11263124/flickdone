import { cn } from '@/lib/utils';
import type { ReviewPreview } from '../hooks/use-review-preview';

/**
 * 02 아래 바의 상태 줄. 파일 준비 상태를 보이다가, 모두 준비됐는데 이대로 받으면 운영자 확인으로 가면 그 안내로 바꾼다.
 * 제목은 화면 문구, 설명은 서버 문구(reviewNotice)만 쓴다. 검토 대상 파일은 파일 탭이 따로 표시한다
 */
export function FinalizeStatus({
  summary,
  review,
}: Readonly<{
  summary: { allReady: boolean; text: string };
  review: ReviewPreview | null;
}>) {
  return (
    <div role="status" className={cn(review && 'break-keep lg:max-w-md')}>
      {review ? (
        <div className="grid gap-0.5 rounded-card bg-warning-bg px-3 py-2">
          <p className="text-label font-semibold text-warning">
            이대로 받으면 운영자 확인이 필요해요
          </p>
          {review.notice && (
            <p className="text-caption text-foreground">{review.notice}</p>
          )}
        </div>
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
