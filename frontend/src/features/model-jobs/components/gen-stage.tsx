'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { LengthUnit } from '@/features/files/utils/model-file';
import { ModelViewer } from '@/features/model-viewer/components/model-viewer';
import type { TextToModel } from '../hooks/use-text-to-model';
import { jobPhase, type JobPhase } from '../utils/job-progress';
import { GenConfirmStage } from './gen-confirm';
import { GenResultStage } from './gen-result-stage';
import type { ModelViewerProps } from './model-viewer-slot';
import { ShapeLoader } from './shape-loader';

/**
 * 말로 만든 결과를 3D 뷰어(S15P31D110-48 · 56 · 57)로 그린다. 치수는 모델 칸 아래 줄이 보여 주어 뷰어에서 되풀이하지 않고,
 * 누르는 동안 처음 모양 · 모서리 단추를 넘긴다 (S15P31D110-236)
 */
export function renderJobViewer(props: ModelViewerProps): ReactNode {
  return (
    <ModelViewer
      model={props.model}
      holdModel={props.holdModel}
      // 처음 모양을 누르는 동안에도 그 크기로 바닥 눈금을 깐다 (5차 QA 21번)
      holdDimensionsMm={props.holdSizeMm}
      holding={props.holding}
      corner={props.corner}
      onLoadError={(key) => props.onLoadError?.(key)}
      // 처음부터 바닥 눈금을 깐다. 없으면 확정 뒤 파일 분석이 끝날 때 눈금이 갑자기 생긴다 (4차 QA 3번)
      dimensionsMm={props.sizeMm}
      showDimensions={false}
      // 넓은 화면은 고정 높이(384px) 대신 자리 높이를 채운다 (4차 QA 1번)
      fillDesktop
    />
  );
}

/** 접수한 작업의 미리보기 칸: 실패 · 그만둠이면 한 줄, 기다리거나 만드는 중이면 도형 로딩과 한 줄 */
function jobBody(phase: JobPhase | null, stopped: boolean): ReactNode {
  if (stopped) {
    return (
      <div className="grid justify-items-center gap-1.5 px-4 py-10 text-center">
        <p className="text-title font-semibold">
          {phase === 'failed' ? '모양을 만들지 못했어요' : '그만 만들었어요'}
        </p>
        <p className="text-label text-muted-foreground">
          AI 대화에서 다시 만들 수 있어요
        </p>
      </div>
    );
  }
  return (
    <div className="grid justify-items-center gap-4 px-4 py-10 text-center">
      <ShapeLoader />
      <div className="grid gap-1.5">
        <p className="text-title font-semibold">
          {phase === 'queued'
            ? '만들 차례를 기다리고 있어요'
            : '모양을 만들고 있어요'}
        </p>
        <p className="text-label text-muted-foreground">
          그동안 다른 파일을 올리거나 둘러봐도 돼요
        </p>
      </div>
    </div>
  );
}

/**
 * 02 모델 준비 미리보기 칸의 말로 만들기 (와이어프레임 GenConfirm · GenProgress · GenResult 왼쪽, S15P31D110-236).
 * - 차례 기다리기 · 만드는 중: 별 입자가 모였다 흩어지는 3D 도형 로딩과 한 줄 (4차 QA -413). 진행 막대 · '그만 만들기'는 AI 대화의 진행 카드(GenJobPanel)에 있다.
 *   그동안 다른 파일을 올리거나 다른 칩을 골라 봐도 된다
 * - 실패: 한 줄. 까닭과 '다시 만들기'는 AI 대화에 있다.
 *   다 만든 모양을 말로 고치다 실패 · 멈췄으면 고치기 전 모양을 그대로 보인다(5차 QA 6번)
 * - 다 만들었으면 고른 모양 하나를 크게(GenResultStage)
 * - 확인 카드를 보는 동안: "확인하면 여기서 모양을 만들어요"
 * - 아직 글이 없으면 무엇을 할지 한 줄
 */
export function GenStage({
  flow,
  unit,
}: Readonly<{
  flow: TextToModel;
  /** 다 만든 모양 아래 치수를 보이는 단위 (3차 QA 5번) */
  unit?: LengthUnit;
}>) {
  const { state, tracked, versions, selected } = flow;
  const phase =
    state.step === 'job' && tracked.job ? jobPhase(tracked.job) : null;

  const stopped = phase === 'failed' || phase === 'canceled';
  let body: ReactNode;
  if (
    state.step === 'job' &&
    phase !== 'succeeded' &&
    !(stopped && versions.length > 0)
  ) {
    body = jobBody(phase, stopped);
  } else if (versions.length > 0) {
    return (
      <GenResultStage
        versions={versions}
        selected={selected}
        renderViewer={renderJobViewer}
        unit={unit}
      />
    );
  } else if (state.step === 'confirm') {
    body = (
      <GenConfirmStage
        kind={state.interpretation.plan?.generative?.mode ?? 'PRECISE_EDIT'}
      />
    );
  } else {
    body = (
      <div className="grid justify-items-center gap-1.5 px-4 py-10 text-center">
        <p className="text-title font-semibold">
          만들고 싶은 모양을 적어주세요
        </p>
        <p className="text-label text-muted-foreground">
          AI 대화에 적으면 여기서 모양을 만들어요
        </p>
      </div>
    );
  }
  return (
    <div className="grid min-h-80 content-center bg-canvas lg:flex-1">
      {body}
    </div>
  );
}

/**
 * 말로 만드는 모델 칩의 ✕를 누르면 한 번 묻는다. 견적에 넣지 않은 모양이라 빼면 이 화면에서 다시 볼 수 없다.
 * 같은 글로 다시 만들 수 있어 '빼기'는 꽉 찬 파랑이다 (docs/ui-rules.md 2.11)
 */
export function GenRemoveConfirm({
  name,
  open,
  onOpenChange,
  onConfirm,
}: Readonly<{
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}>) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="confirm">
        <DialogHeader showCloseButton={false}>
          <DialogTitle>대화로 만든 모양을 뺄까요?</DialogTitle>
          <DialogDescription>
            빼면 이 모양과 대화를 다시 볼 수 없어요.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <p className="rounded-card bg-secondary px-3 py-2 text-label">
            {name}
          </p>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="quiet">취소</Button>
          </DialogClose>
          <Button variant="quiet-primary" onClick={onConfirm}>
            빼기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
