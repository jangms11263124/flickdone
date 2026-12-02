'use client';

import { Button } from '@/components/ui/button';
import { RetryAlert } from './retry-alert';

export type UploadNextStepProps = {
  creating: boolean;
  createError: string | null;
  busy: boolean;
  /** 다 올린 파일 수 */
  doneCount: number;
  selectedCount?: number;
  problemCount: number;
  onNext: () => void;
  onRetryCreate: () => void;
  /** 누른 뒤 처리 중 문구. 견적 시작은 견적을 만들고, 제작 조건 화면은 이미 있는 견적에 넣는다 */
  creatingText?: string;
  /**
   * 버튼 바로 왼쪽에 잠깐 띄우는 안내(박스 없이 작은 글자). 확정하지 않은 말로 만든 모델이 있을 때
   * '말로 만든 모델을 확정해주세요' (2차 QA 묶음 ④ 7번). 상태 영역은 늘 그려 두고 글만 바꾼다(docs/ui-rules.md 10.4)
   */
  notice?: string | null;
};

/** 올리기가 끝난 뒤 상태 줄: 올리지 못한 파일이 있으면 그 안내, 아니면 고르거나 올린 수 */
function uploadCountText(
  doneCount: number,
  selectedCount: number,
  problemCount: number,
) {
  const readyCount = doneCount + selectedCount;
  if (problemCount > 0) {
    return readyCount > 0
      ? `올리지 못한 ${problemCount}개는 빼고 만들어요`
      : '다시 올리거나 다른 파일을 골라주세요.';
  }
  return selectedCount > 0
    ? `파일 ${readyCount}개를 선택했어요`
    : `파일 ${doneCount}개를 올렸어요`;
}

/** 다음 버튼 글: 올리지 못한 파일을 빼고 넘어가면 무엇으로 계속하는지 알린다 */
function nextLabel(
  selectedCount: number,
  problemCount: number,
  readyCount: number,
) {
  if (problemCount > 0 && readyCount > 0)
    return selectedCount > 0 ? '선택한 파일로 계속' : '올린 파일로 계속';
  return '제작 조건 고르기';
}

/**
 * 파일 칸 아래 다음 할 일 (S15P31D110-344). 견적 시작 화면과 제작 조건 화면의 빈 파일 칸이 같이 쓴다: 다 올릴 때까지 기다렸다가 고객이 '제작 조건 고르기'로 넘어간다.
 * 올리지 못한 파일이 있으면 그 파일을 빼고 '올린 파일로 계속'. 견적을 만드는 중 · 실패도 이 자리에 둔다
 */
export function UploadNextStep({
  creating,
  createError,
  busy,
  doneCount,
  selectedCount = 0,
  problemCount,
  onNext,
  onRetryCreate,
  creatingText = '견적을 만드는 중이에요',
  notice = null,
}: Readonly<UploadNextStepProps>) {
  if (createError && !creating) {
    // 누른 버튼이 사라지므로 '다시 시도'로 포커스를 옮겨 키보드 · 화면 읽기 고객이 실패를 놓치지 않게 한다 (S15P31D110-344)
    return (
      <RetryAlert
        message={createError}
        actionLabel="다시 시도"
        onRetry={onRetryCreate}
        autoFocus
      />
    );
  }
  const readyCount = doneCount + selectedCount;
  // 만드는 동안에도 버튼을 그대로 두고 처리 중으로만 바꾼다(버튼이 사라지면 키보드 포커스가 페이지 처음으로 돌아간다)
  let status: string;
  if (creating) status = creatingText;
  else if (busy) status = '파일을 올리는 중이에요';
  else status = uploadCountText(doneCount, selectedCount, problemCount);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {/* 만드는 중 문구는 위 상태 영역이 읽어 주므로 여기서는 두 번 읽지 않는다 */}
      <p
        aria-live={creating ? 'off' : 'polite'}
        className="min-w-0 text-label text-muted-foreground"
      >
        {status}
      </p>
      <div className="ml-auto flex items-center gap-2">
        {/* 노랑은 고객이 할 일 색이다 (docs/ui-rules.md 5.6) */}
        <output
          className={notice ? 'block text-caption text-warning' : 'sr-only'}
        >
          {notice}
        </output>
        {/* 아래 형식 · 단위 줄보다 무겁지 않게 작은 버튼 (S15P31D110-370 · -380) */}
        <Button
          variant="primary"
          size="xs"
          disabled={busy || readyCount === 0}
          loading={creating}
          onClick={onNext}
        >
          {nextLabel(selectedCount, problemCount, readyCount)}
        </Button>
      </div>
    </div>
  );
}
