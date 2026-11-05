export type ModelDimensionsMm = { x: number; y: number; z: number };

export type ViewerModel = {
  /** 파일 또는 분석 결과가 바뀌면 함께 바꿉니다. */
  key: string;
  /** null이면 주소를 기다리는 중입니다. 서명 주소는 저장하거나 로그로 남기지 않습니다. */
  url: string | null;
  /** URL 확장자가 아니라 실제 응답의 형식입니다. PREVIEW 응답은 항상 stl입니다. */
  format: 'stl' | 'obj';
  label: string;
};

export type ModelViewerProps = {
  /** null이면 선택한 파일이 없습니다. */
  model: ViewerModel | null;
  /** 서버에서 전달받은 치수만 표시합니다. 뷰어의 정규화된 좌표는 측정값이 아닙니다. */
  dimensionsMm?: ModelDimensionsMm | null;
  onLoadError?: (key: string) => void;
  className?: string;
};
