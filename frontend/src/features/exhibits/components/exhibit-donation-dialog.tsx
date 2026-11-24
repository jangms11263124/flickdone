'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { formatMoney } from '@/lib/format';
import {
  fetchExhibitDonationEstimate,
  type ExhibitDonationEstimate,
} from '../api/exhibits-api';

const unavailableMessage = {
  MODEL_MISSING: '공개된 촉각 모델이 없어 기부 금액을 계산할 수 없어요.',
  CONDITIONS_UNAVAILABLE: '이 작품의 제작 조건을 준비 중이에요.',
  ANALYSIS_REQUIRED: '이 작품의 기부 금액을 준비 중이에요.',
  REVIEW_REQUIRED: '제작 가능 여부를 확인한 뒤 기부 금액을 안내할 수 있어요.',
} as const;

/** 기부 금액 상태 영역의 내용. output 안에는 글 요소만 둘 수 있어 p · div 대신 block span으로 그린다 */
function EstimateStatus({
  estimate,
  failed,
}: Readonly<{ estimate: ExhibitDonationEstimate | null; failed: boolean }>) {
  if (estimate?.status === 'READY') {
    return (
      <span className="grid gap-1">
        <span className="block text-label text-muted-foreground">
          기부 금액
        </span>
        <span className="block text-section font-bold tabular-nums">
          {formatMoney(estimate.amountKrw)}
        </span>
        <span className="block text-caption text-muted-foreground">
          {estimate.materialName}
          {estimate.finishNames.length > 0 &&
            ` · ${estimate.finishNames.join(', ')}`}
          {` · 적층 높이 ${estimate.layerHeightMm}mm · 1개 · 부가세 포함`}
        </span>
      </span>
    );
  }
  if (failed) {
    return (
      <span className="block text-label text-danger">
        기부 금액을 불러오지 못했어요. 다시 시도해주세요.
      </span>
    );
  }
  if (estimate?.status === 'UNAVAILABLE') {
    return (
      <span className="block text-label text-muted-foreground">
        {unavailableMessage[estimate.reason]}
      </span>
    );
  }
  return (
    <span className="block text-label text-muted-foreground">
      {estimate?.status === 'PREPARING'
        ? '작품 모델을 분석 중이에요. 잠시 후 금액을 다시 불러와주세요.'
        : '기부 금액을 계산하고 있어요.'}
    </span>
  );
}

/** 실제 견적 엔진의 금액을 조회한다. 확인 버튼은 시안이며 결제·기부 접수는 하지 않는다. */
export function ExhibitDonationDialog({
  number,
}: Readonly<{ number: number }>) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<'museum' | 'museum-contrast'>('museum');
  const trigger = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const [estimate, setEstimate] = useState<ExhibitDonationEstimate | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  async function loadEstimate() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setEstimate(null);
    setFailed(false);
    try {
      const result = await fetchExhibitDonationEstimate(
        number,
        controller.signal,
      );
      if (!controller.signal.aborted) setEstimate(result);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    }
  }

  function changeOpen(nextOpen: boolean) {
    request.current?.abort();
    if (nextOpen) {
      // Dialog는 body에 포털로 열리므로 작품 화면의 전용 테마를 함께 넘긴다.
      const currentTheme =
        trigger.current?.closest<HTMLElement>('[data-theme]')?.dataset.theme;
      setTheme(currentTheme === 'museum-contrast' ? currentTheme : 'museum');
      void loadEstimate();
    }
    setOpen(nextOpen);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button ref={trigger} variant="primary" size="sm">
          기부하기
        </Button>
      </DialogTrigger>
      <DialogContent
        size="confirm"
        data-theme={theme}
        style={{ colorScheme: theme === 'museum-contrast' ? 'dark' : 'light' }}
      >
        <DialogHeader showCloseButton={false}>
          <DialogTitle>이 작품으로 기부할까요?</DialogTitle>
          <DialogDescription>
            이 작품을 1개 제작하는 금액만큼 기부해요.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-3">
          <output className="block">
            <EstimateStatus estimate={estimate} failed={failed} />
          </output>
          {(failed || estimate?.status === 'PREPARING') && (
            <Button
              variant="soft"
              size="sm"
              className="justify-self-start"
              onClick={() => void loadEstimate()}
            >
              금액 다시 불러오기
            </Button>
          )}
          <p className="text-caption text-muted-foreground">
            현재는 안내 화면으로, 실제 기부나 결제는 진행되지 않아요.
          </p>
        </DialogBody>
        <DialogFooter>
          <Button variant="quiet" onClick={() => changeOpen(false)}>
            취소
          </Button>
          <Button
            variant="quiet-primary"
            disabled={estimate?.status !== 'READY'}
            onClick={() => changeOpen(false)}
          >
            기부하기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
