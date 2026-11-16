'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ModelViewer } from './model-viewer';
import type { ViewerModel } from '../types';

const MODEL: ViewerModel = {
  key: 'divider-preview-block',
  url: '/samples/viewer/block.stl',
  format: 'stl',
  label: '샘플 블록',
};
const SIZE = { x: 20, y: 30, z: 10 };

/** 인증·견적 API 없이 실제 뷰어와 테마별 구분선을 확인하는 개발 전용 화면. */
export function LightPreviewExample() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [unit, setUnit] = useState<'mm' | 'inch'>('mm');
  const size = unit === 'mm' ? '20.0 × 30.0 × 10.0' : '0.787 × 1.181 × 0.394';
  const measurements = [
    [`크기 (${unit})`, size],
    ['부피', '6.0 cm³'],
    ['표면적', '22.0 cm²'],
  ];

  return (
    <main
      data-theme={theme}
      className="min-h-screen bg-canvas px-4 py-8 text-foreground md:px-8"
    >
      <div className="mx-auto grid max-w-6xl gap-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-page font-semibold">라이트 모드 구분선 확인</h1>
            <p className="mt-2 text-label text-muted-foreground">
              로그인 없이 확인하는 샘플 블록입니다. 실제 견적은 생성하지
              않습니다.
            </p>
          </div>
          <Button
            variant="secondary"
            onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
          >
            {theme === 'light' ? '다크 모드로 보기' : '라이트 모드로 보기'}
          </Button>
        </header>
        <section
          aria-label="미리보기"
          className="overflow-hidden rounded-board border border-stage-border bg-stage"
        >
          <div className="flex min-h-14 items-center gap-4 border-b border-stage-border px-4 py-2">
            <h2 className="text-label font-semibold">미리보기</h2>
            <span className="rounded-button border border-primary bg-accent px-4 py-2 text-label font-semibold">
              샘플 블록
            </span>
          </div>
          <ModelViewer
            model={MODEL}
            dimensionsMm={SIZE}
            showDimensions={false}
            sourceUnitMm={1}
            corner={
              <span className="rounded-button bg-glass px-3 py-1 text-caption text-muted-foreground">
                원본 파일 단위: mm
              </span>
            }
          />
          <dl className="grid border-t border-stage-border sm:grid-cols-3">
            {measurements.map(([term, value]) => (
              <div
                key={term}
                className="flex flex-wrap items-baseline gap-2 border-stage-border px-4 py-3 not-first:border-t sm:not-first:border-t-0 sm:not-first:border-l"
              >
                <dt className="text-caption text-muted-foreground">{term}</dt>
                <dd className="text-label font-semibold tabular-nums">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          <fieldset className="flex items-center gap-4 border-t border-stage-border px-4 py-3">
            <legend className="sr-only">표시 단위</legend>
            <span className="text-label text-muted-foreground">표시 단위</span>
            {(['mm', 'inch'] as const).map((value) => (
              <label
                key={value}
                className="flex min-h-11 items-center gap-2 text-label"
              >
                <input
                  type="radio"
                  name="preview-unit"
                  value={value}
                  checked={unit === value}
                  onChange={() => setUnit(value)}
                  className="size-4 accent-primary"
                />
                {value}
              </label>
            ))}
          </fieldset>
        </section>
      </div>
    </main>
  );
}
