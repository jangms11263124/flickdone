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
  specReview = false,
  dueDateReview = false,
  className,
}: Readonly<{
  summary: ReadinessNote;
  review: ReviewPreview | null;
  checkFailed?: boolean;
  /**
   * 붙인 사양서를 운영자가 확인한다. '사양서 확인' 사유만 보이고 할 일 문구는 두지 않는다
   * (docs/api.md 5장 finalize, 2026-11-14 2차 QA 37번)
   */
  specReview?: boolean;
  dueDateReview?: boolean;
  className?: string;
}>) {
  const quiet = finalizeStatusKind(summary, review, checkFailed) === 'quiet';
  // 검토 대상 품목이 있으면 itemReasons는 품목마다 사유를 하나 이상 담는다 (없으면 '제작 조건 확인' 하나)
  const itemTags =
    (review?.itemNos.size ?? 0) > 0 ? (review?.itemReasons?.length ?? 1) : 0;
  const reasons = [dueDateReview, specReview].filter(Boolean).length + itemTags;
  return (
    <div role="status" className={cn(quiet && 'sr-only', className)}>
      {review ? (
        // 넓은 화면은 제목과 낮춘 사유 태그를 한 줄에 두어 버튼 높이 안에 들고, 상자가 생겨도 아래 바 높이가 그대로다.
        // 사유가 둘 이상이면 1024~1279px에서는 한 줄이 아래 바 폭을 넘어 제목 줄 · 태그 줄 두 줄로 둔다(높이는 그대로).
        // 휴대폰은 제목 옆에 태그를 이어 두고 넘치면 줄을 바꾼다 (2026-11-14 2차 QA 2번)
        <div
          className={cn(
            'flex flex-wrap items-center gap-x-2 rounded-card bg-warning-bg px-3 py-0.5 lg:flex-nowrap lg:[&_li]:flex lg:[&_li>*]:py-0.5 lg:[&_ul]:flex-nowrap lg:[&_ul]:py-0',
            reasons > 1
              ? 'lg:grid lg:justify-items-start xl:flex xl:justify-items-normal xl:py-1.5'
              : 'lg:py-1.5',
          )}
        >
          <p className="text-label font-semibold whitespace-nowrap text-warning">
            이대로 받으면 운영자 확인이 필요해요
          </p>
          <ReviewReasonTags
            dueDateReview={dueDateReview}
            specReview={specReview}
            itemReview={review.itemNos.size > 0}
            itemReasons={review.itemReasons}
          />
          {/* 서버 설명(reviewNotice)은 확인 창이 같은 말을 하므로 두지 않는다 (2026-11-13 QA 88번) */}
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
