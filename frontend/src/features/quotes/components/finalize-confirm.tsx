'use client';

import { TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Sentences } from '@/components/ui/sentences';
import {
  MANUAL_PRICE_NOTICE,
  reviewTags,
  type ReviewReason,
} from '../utils/review-reasons';
import { ReviewReasonGroups } from './review-reason-tags';

const REVIEW_WAIT_NOTICE =
  '확인하는 동안에는 견적을 고칠 수 없어요. 결과는 메일로 알려드릴게요.';

/**
 * 이대로 받으면 운영자 확인으로 가는 견적을 받기 전에 한 번 더 묻는다 (02 견적 받기 · 05-2 다음 차수 견적 받기).
 * 검토 중에는 고치거나 철회할 수 없어서 확인받는다. 두 곳 모두 서버도 확인을 요구해
 * (acceptReview · 409 REVIEW_CONFIRMATION_REQUIRED) 이 창으로 받은 확인을 보낸다.
 * 제목 아래에 왜 확인이 필요한지 사유 태그를 둔다. 품목이 둘 이상이면 품목 이름 아래에 그 품목의 태그를 둔다 (2026-11-19 시안).
 * 열면 첫 버튼(조건 고치기)에 포커스가 간다
 */
export function FinalizeConfirm({
  open,
  onOpenChange,
  onConfirm,
  reasons,
  itemCount,
  nameOf,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  /** 서버가 보낸 사유(미리보기 또는 409 details). 받지 못했으면 null */
  reasons: readonly ReviewReason[] | null;
  /** 견적의 품목 수. 둘 이상이면 품목 이름을 함께 보인다 */
  itemCount: number;
  nameOf: (itemNo: number) => string | undefined;
}>) {
  const { groups, manualPrice } = reviewTags(reasons);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="confirm">
        <DialogHeader showCloseButton={false}>
          {/* 견적을 고칠 수 없게 되는 일이라 경고색 아이콘 · 제목으로 둔다 (2026-11-13 QA 89번) */}
          <DialogTitle className="flex items-center gap-2 text-warning">
            <TriangleAlert aria-hidden="true" className="size-5 shrink-0" />
            운영자 확인이 필요해요
          </DialogTitle>
          <ReviewReasonGroups
            groups={groups}
            nameOf={nameOf}
            showNames={itemCount > 1}
          />
          <DialogDescription>
            {/* 운영자가 정한 금액은 경고가 아니라 안내라 태그 대신 설명 첫 문장으로 둔다 */}
            <Sentences
              text={
                manualPrice
                  ? `${MANUAL_PRICE_NOTICE} ${REVIEW_WAIT_NOTICE}`
                  : REVIEW_WAIT_NOTICE
              }
            />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="quiet">조건 고치기</Button>
          </DialogClose>
          <Button variant="quiet-primary" onClick={onConfirm}>
            이대로 받기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
