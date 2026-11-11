'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ModelViewer } from './model-viewer';
import type { ViewerModel } from '../types';

const GENERATED: ViewerModel = {
  key: 'orientation-generated',
  url: '/samples/viewer/orientation-chair.glb',
  format: 'glb',
  label: '모델 제작 결과',
};
const LEGACY: ViewerModel = {
  key: 'orientation-legacy',
  url: '/samples/viewer/orientation-chair.stl',
  format: 'stl',
  label: '수정 전 견적 미리보기',
};
const FIXED: ViewerModel = {
  ...LEGACY,
  key: 'orientation-fixed',
  upAxis: 'Z',
  label: '수정 후 견적 미리보기',
};
const MODELS = { generated: GENERATED, legacy: LEGACY, fixed: FIXED };
const LABELS = {
  generated: '제작 결과 · GLB',
  legacy: '수정 전 견적 · 90도 회전 재현',
  fixed: '수정 후 견적 · 방향 유지',
};

/** 실제 뷰어·로더로 확인하는 개발 전용 재현 화면. 로그인·백엔드·GPU는 호출하지 않는다. */
export function OrientationExample() {
  const [mode, setMode] = useState<keyof typeof MODELS>('generated');
  return (
    <main className="mx-auto grid max-w-content gap-6 px-4 py-10">
      <div className="grid gap-2">
        <h1 className="text-page font-semibold">모델 방향 전환 테스트</h1>
        <p className="text-body text-muted-foreground">
          같은 의자 모델의 제작 미리보기와 견적 미리보기를 비교합니다. 등받이와
          한쪽 팔걸이의 방향을 확인해주세요.
        </p>
        <p className="text-label text-muted-foreground">
          로컬 샘플을 실제 3D 뷰어로 표시합니다. AI 생성·파일 등록 API·견적
          계산은 이 화면에서 호출하지 않습니다.
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="grid content-start gap-3">
          <h2 className="text-section font-semibold">기준: 모델 제작 결과</h2>
          <ModelViewer model={GENERATED} showDimensions={false} />
        </section>
        <section className="grid content-start gap-3">
          <h2 className="text-section font-semibold" aria-live="polite">
            {LABELS[mode]}
          </h2>
          <ModelViewer model={MODELS[mode]} showDimensions={false} />
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="secondary" onClick={() => setMode('generated')}>
              제작 결과로 돌아가기
            </Button>
            <Button variant="secondary" onClick={() => setMode('legacy')}>
              수정 전 오류 재현
            </Button>
            <Button onClick={() => setMode('fixed')}>
              견적으로 전환 · 수정 적용
            </Button>
          </div>
        </section>
      </div>
      <ol className="list-decimal space-y-2 pl-6 text-body">
        <li>처음에는 양쪽 의자가 같은 방향인지 확인합니다.</li>
        <li>‘수정 전 오류 재현’을 누르면 오른쪽 의자가 90도 돌아갑니다.</li>
        <li>
          ‘견적으로 전환 · 수정 적용’을 누르면 왼쪽과 같은 방향을 유지합니다.
        </li>
        <li>
          마우스로 회전·확대해 보신 뒤 양쪽 ‘시점 초기화’를 누르면 다시 비교할
          수 있습니다.
        </li>
      </ol>
    </main>
  );
}
