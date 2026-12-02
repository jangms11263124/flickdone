'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ModelViewer } from './model-viewer';
import type { ViewerModel } from '../types';

const STL: ViewerModel = {
  key: 'sample-stl',
  url: '/samples/viewer/block.stl',
  format: 'stl',
  label: 'STL 예시',
};
const OBJ: ViewerModel = {
  key: 'sample-obj',
  url: '/samples/viewer/block.obj',
  format: 'obj',
  label: 'OBJ 예시',
};

/** 로그인·백엔드 없이 확인하는 인계 예시. 개발 경로에서만 노출합니다. */
export function ViewerExample() {
  const [model, setModel] = useState<ViewerModel | null>(STL);
  const [mounted, setMounted] = useState(true);
  return (
    <main className="mx-auto grid max-w-content gap-6 px-4 py-10">
      <div>
        <h1 className="text-page font-semibold">3D 뷰어 확인</h1>
        <p className="mt-2 text-label text-muted-foreground">
          직접 만든 20 × 30 × 10mm 샘플입니다. 실제 API를 호출하지 않아요.
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => setModel(STL)}>STL 예시</Button>
        <Button onClick={() => setModel(OBJ)}>OBJ 예시</Button>
        <Button onClick={() => setModel(null)}>파일 없음</Button>
        <Button onClick={() => setModel({ ...STL, key: 'loading', url: null })}>
          로딩
        </Button>
        <Button
          onClick={() =>
            setModel({
              ...STL,
              key: 'error',
              url: '/samples/viewer/not-found.stl',
            })
          }
        >
          오류
        </Button>
        <Button
          onClick={() =>
            setModel({
              ...OBJ,
              key: 'invalid',
              url: 'data:text/plain,invalid-model',
            })
          }
        >
          잘못된 파일
        </Button>
        <Button onClick={() => setMounted((value) => !value)}>
          {mounted ? '뷰어 제거' : '뷰어 다시 표시'}
        </Button>
      </div>
      {mounted && (
        <ModelViewer
          model={model}
          dimensionsMm={
            model === STL || model === OBJ ? { x: 20, y: 30, z: 10 } : null
          }
          className="rounded-card border border-border"
        />
      )}
    </main>
  );
}
