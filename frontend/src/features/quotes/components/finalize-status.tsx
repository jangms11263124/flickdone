import { Sentences } from '@/components/ui/sentences';
import { ReviewReasonTags } from './review-reason-tags';
import { cn } from '@/lib/utils';
import type { ReviewPreview } from '../hooks/use-estimate-preview';

type ReadinessNote = { allReady: boolean; hasNote: boolean; text: string };

/**
 * 상태 줄에 보이는 것: 운영자 확인 상자(review) · 글 한 줄(text) · 읽는 사람에게만(quiet).
 * 모두 준비되고 더 알릴 말이 없으면 '견적 받기'가 켜져 있어 따로 보이지 않고 읽는 사람에게만 알린다
 */
export function finalizeStatusKind(
  summary: ReadinessNote,
  review: ReviewPreview | null,
  checkFailed = false,
) {
  if (review) return 'review';
  if (!checkFailed && summary.allReady && !summary.hasNote) return 'quiet';
  return 'text';
}

/**
 * 02 아래 바의 상태 줄. 파일 준비 상태를 보이다가, 모두 준비됐는데 이대로 받으면 운영자 확인으로 가면 그 안내로 바꾼다.
 * 제목은 화면 문구, 설명은 서버 문구(reviewNotice)만 쓴다. 검토 대상 파일은 파일 탭이 따로 표시한다.
 * 견적 받기를 눌렀는데 판정을 못 받았으면(checkFailed) 한 번 더 누르면 받는다고 알린다
 */
export function FinalizeStatus({
  summary,
  review,
  checkFailed = false,
  specNote,
  dueDateReview = false,
  compact = false,
  className,
}: Readonly<{
  summary: ReadinessNote;
  review: ReviewPreview | null;
  checkFailed?: boolean;
  /**
   * 운영자 확인 안내에 덧붙일 할 일. 붙인 사양서를 AI에게 보내지 않았으면 운영자가 사양서를 확인한다
   * (docs/screens.md 5장 64번, docs/api.md 5장 finalize)
   */
  specNote?: string;
  dueDateReview?: boolean;
  /** 좁은 화면에서 아래 바를 접었을 때: 운영자 확인 제목만 보이고 설명은 읽는 사람에게만 남긴다 */
  compact?: boolean;
  className?: string;
}>) {
  const quiet = finalizeStatusKind(summary, review, checkFailed) === 'quiet';
  return (
    <div
      role="status"
      className={cn(review && 'lg:max-w-md', quiet && 'sr-only', className)}
    >
      {review ? (
        <div
          className={cn(
            'grid gap-0.5 rounded-card bg-warning-bg px-3 py-2',
            compact && 'max-lg:py-1.5',
          )}
        >
          <p className="text-label font-semibold text-warning">
            이대로 받으면 운영자 확인이 필요해요
          </p>
          <ReviewReasonTags
            dueDateReview={dueDateReview}
            specReview={!!specNote}
            itemReview={review.itemNos.size > 0}
          />
          {review.notice && (
            <p
              className={cn(
                'text-caption text-foreground',
                compact && 'max-lg:sr-only',
              )}
            >
              <Sentences text={review.notice} />
            </p>
          )}
          {specNote && (
            <p className="text-caption font-semibold text-foreground">
              {specNote}
            </p>
          )}
        </div>
      ) : checkFailed ? (
        <p className="text-label text-warning">
          <Sentences text="확인하지 못했어요. 한 번 더 누르면 바로 받아요." />
        </p>
      ) : (
        // 요약 줄 아래 덧붙이는 상태라 작은 글에 옅은 색으로 둔다
        <p
          className={cn(
            'text-caption',
            summary.allReady ? 'text-success/80' : 'text-warning/80',
          )}
        >
          {summary.text}
        </p>
      )}
    </div>
  );
}
