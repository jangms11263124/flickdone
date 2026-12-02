import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import type {
  ModelDimensionsMm,
  ViewerModel,
} from '@/features/model-viewer/types';

/**
 * 뷰어에 띄울 모델 하나 (3D 뷰어의 ViewerModel). 말로 만들기 결과는 glb(preview.glb), 올린 파일(02 · S15P31D110-235의 원본)은 stl · obj.
 * key는 작업 번호, url은 몇 분 뒤 닫히는 서명 URL이라 못 열면 onLoadError로 알린다(null이면 불러오는 중), label은 화면 읽기용 이름
 */
export type { ViewerModel };

/**
 * 3D 뷰어에 넘기는 값 (뷰어는 S15P31D110-48 · 56 · 57). 이 모양으로 치형 님께 요청한다.
 * - model: 한 번에 하나만 모델 칸 크기 그대로 크게 띄운다. 두 모양을 나란히 비교하지 않는다(2026-11-03 민석)
 * - 색: 출력될 모습(회색 레진 한 색)으로 그린다. AI가 그린 색 보기는 두지 않는다 — 색은 제작 조건의 재질에서 고른다(2026-11-04 민석)
 * - gridMm: 바닥 격자 한 칸 길이(mm). 모델은 mm 단위라 실제 크기를 가늠하게 한다(뷰어에 격자가 생기면 쓴다)
 * - holdModel · holding: 누르는 동안 보일 처음 모양. 카메라 각도를 그대로 둔 채 바꿔 보인다 (S15P31D110-236)
 * - corner: 뷰어 왼쪽 위 모서리 단추('누르고 있으면 처음 모양')
 */
export type ModelViewerProps = {
  model: ViewerModel;
  gridMm: number;
  /**
   * 고른 모양의 실제 크기(mm, 작업 결과 result.mesh.bboxMm). 뷰어가 이 크기로 바닥 눈금을 깐다.
   * 확정 뒤 그 파일 분석이 끝나 올린 파일 뷰어로 바뀌어도 같은 크기라 눈금이 이어진다 (4차 QA 3번)
   */
  sizeMm?: ModelDimensionsMm | null;
  onLoadError?: (key: string) => void;
  holdModel?: ViewerModel | null;
  /** 누르는 동안 보일 처음 모양의 실제 크기(mm, 처음 작업의 result.mesh.bboxMm). 그동안 이 크기로 바닥 눈금을 깐다 (5차 QA 21번) */
  holdSizeMm?: ModelDimensionsMm | null;
  holding?: boolean;
  corner?: ReactNode;
};

/**
 * 뷰어가 올 때까지의 자리. 02 모델 칸의 뷰어 자리(quote-edit.tsx data-slot="model-viewer")와 같은 문구 · 높이다
 */
export function ModelViewerPlaceholder() {
  return (
    <div className="grid min-h-64 w-full place-items-center px-4 py-10 text-center md:min-h-80">
      <p className="text-label text-muted-foreground">
        3D 미리보기는 준비 중이에요
      </p>
    </div>
  );
}

/** 뷰어 자리. renderViewer를 넘기면 그 뷰어를, 없으면 자리 표시를 그린다 */
export function ModelViewerSlot({
  renderViewer,
  className,
  ...props
}: Readonly<
  ModelViewerProps & {
    renderViewer?: (props: ModelViewerProps) => ReactNode;
    /** 넓은 화면에서 칸 높이를 채울 때 등 자리 크기를 덧붙인다 */
    className?: string;
  }
>) {
  return (
    <fieldset
      data-slot="model-viewer"
      aria-label={`${props.model.label} 3D 미리보기`}
      className={cn(
        'flex min-h-64 min-w-0 items-stretch md:min-h-80',
        className,
      )}
    >
      {renderViewer ? renderViewer(props) : <ModelViewerPlaceholder />}
    </fieldset>
  );
}
