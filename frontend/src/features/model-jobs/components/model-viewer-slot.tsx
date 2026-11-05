import type { ReactNode } from 'react';

/** 뷰어에 띄울 모델 하나 */
export type ViewerModel = {
  /** 바뀌면 새로 불러온다 (작업 번호) */
  key: string;
  /** 서명 URL. 몇 분 뒤 닫히므로 못 열면 onLoadError로 알린다. 아직 없으면 null(불러오는 중) */
  url: string | null;
  /** 말로 만들기 결과는 glb, 올린 파일(02 · S15P31D110-235의 원본)은 stl · obj */
  format: 'glb' | 'stl' | 'obj';
  /** 화면 읽기 프로그램용 이름 ("처음 모양" · "수정 1 · 구멍 5mm") */
  label: string;
};

/**
 * 3D 뷰어에 넘기는 값 (뷰어는 S15P31D110-48 · 56 · 57). 이 모양으로 치형 님께 요청한다.
 * - model: 한 번에 하나만 모델 칸 크기 그대로 크게 띄운다. 두 모양을 나란히 비교하지 않는다(2026-11-03 민석)
 * - 색: 출력될 모습(회색 레진 한 색)으로 그린다. AI가 그린 색 보기는 두지 않는다 — 색은 제작 조건의 재질에서 고른다(2026-11-04 민석)
 * - gridMm: 바닥 격자 한 칸 길이(mm). 모델은 mm 단위라 실제 크기를 가늠하게 한다
 */
export type ModelViewerProps = {
  model: ViewerModel;
  gridMm: number;
  onLoadError?: (key: string) => void;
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
  ...props
}: Readonly<
  ModelViewerProps & {
    renderViewer?: (props: ModelViewerProps) => ReactNode;
  }
>) {
  return (
    <div
      data-slot="model-viewer"
      aria-label={`${props.model.label} 3D 미리보기`}
      role="group"
      className="flex min-h-64 items-stretch md:min-h-80"
    >
      {renderViewer ? renderViewer(props) : <ModelViewerPlaceholder />}
    </div>
  );
}
