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
import { ModelViewer } from '@/features/model-viewer/components/model-viewer';
import type { TextToModel } from '../hooks/use-text-to-model';
import { jobPhase } from '../utils/job-progress';
import { GenConfirmStage } from './gen-confirm';
import { GenResultStage } from './gen-result-stage';
import { ModelJobPanel } from './model-job-panel';
import type { ModelViewerProps } from './model-viewer-slot';

/**
 * 말로 만든 결과를 3D 뷰어(S15P31D110-48 · 56 · 57)로 그린다. 치수는 모델 칸 아래 줄이 보여 주어 뷰어에서 되풀이하지 않고,
 * 누르는 동안 처음 모양 · 모서리 단추를 넘긴다 (S15P31D110-236)
 */
export function renderJobViewer(props: ModelViewerProps): ReactNode {
  return (
    <ModelViewer
      model={props.model}
      holdModel={props.holdModel}
      holding={props.holding}
      corner={props.corner}
      onLoadError={(key) => props.onLoadError?.(key)}
      showDimensions={false}
    />
  );
}

/**
 * 02 모델 칸의 말로 만들기 (와이어프레임 GenConfirm · GenProgress · GenResult 왼쪽, S15P31D110-236).
 * - 차례 기다리기 · 만드는 중 · 실패: 진행 카드(ModelJobPanel). 그동안 다른 모델 조건을 골라도 된다
 * - 다 만들었으면 고른 모양 하나를 크게(GenResultStage)
 * - 확인 카드를 보는 동안: "확인하면 여기서 모양을 만들어요"
 * - 아직 글이 없으면 무엇을 할지 한 줄
 */
export function GenStage({ flow }: Readonly<{ flow: TextToModel }>) {
  const { state, tracked, versions, selected } = flow;
  const phase =
    state.step === 'job' && tracked.job ? jobPhase(tracked.job) : null;
  const interpretation =
    'interpretation' in state ? state.interpretation : undefined;

  let body: ReactNode;
  if (state.step === 'job' && phase !== 'succeeded') {
    body = (
      <div className="p-6 max-md:px-4">
        <ModelJobPanel
          job={tracked.job}
          loadError={tracked.error}
          onReload={tracked.retry}
          onCancel={() => void flow.cancel()}
          canceling={tracked.canceling}
          cancelError={tracked.cancelError}
          onRetry={() => void flow.retry()}
          retrying={flow.creating}
          retryError={flow.createError}
          onEditValues={interpretation ? flow.editValues : undefined}
        />
      </div>
    );
  } else if (versions.length > 0) {
    return (
      <GenResultStage
        versions={versions}
        selected={selected}
        onSelect={flow.select}
        renderViewer={renderJobViewer}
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
