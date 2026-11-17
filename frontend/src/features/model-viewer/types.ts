import type { ReactNode } from 'react';

export type ModelDimensionsMm = { x: number; y: number; z: number };
export type ModelLoadFailure =
  'URL_REJECTED' | 'DOWNLOAD_FAILED' | 'INVALID_MODEL' | 'MODEL_TOO_COMPLEX';

export type ViewerModel = {
  /** 파일 또는 분석 결과가 바뀌면 함께 바꿉니다. */
  key: string;
  /** null이면 주소를 기다리는 중입니다. 서명 주소는 저장하거나 로그로 남기지 않습니다. */
  url: string | null;
  /** URL 확장자가 아니라 실제 응답의 형식입니다. PREVIEW 응답은 항상 stl, 말로 만든 결과(preview.glb)는 glb입니다. */
  format: 'stl' | 'obj' | 'glb';
  /**
   * 위쪽 축. STL · OBJ는 생략해도 Z축을 위로 세워 보입니다(S15P31D110-429).
   * GLB는 생략하면 glTF 규격대로 Y축이 위입니다.
   */
  upAxis?: 'Z';
  label: string;
  /**
   * 있으면 받은 파일 내용을 탭이 열린 동안 이 값으로 기억해, 서명 주소가 바뀌어도 다시 받지 않는다.
   * 내용이 바뀌면 값도 바뀌어야 한다(저장소 키 등). 미술관 작품처럼 여러 번 오가며 보는 모델에 쓴다 (5차 QA)
   */
  cacheKey?: string;
};

/**
 * 모델 위에 찍을 점 (운영자 검토의 벽 두께 제외 관측 위치 등, S15P31D110-427).
 * 좌표는 미리보기 파일 좌표(파일 단위, 정규화 전)이고, 뷰어가 모델과 같은 이동 · 축소를 적용한다
 */
export type ViewerMarker = {
  key: string;
  point: [number, number, number];
  /** 있으면 작은 점을 하나 더 찍고 point와 선으로 잇는다 (예: 벽 두께를 잰 반대쪽 면) */
  to?: [number, number, number];
};

export type ModelViewerProps = {
  /** null이면 선택한 파일이 없습니다. */
  model: ViewerModel | null;
  /** 서버에서 전달받은 치수만 표시합니다. 뷰어의 정규화된 좌표는 측정값이 아닙니다. */
  dimensionsMm?: ModelDimensionsMm | null;
  onLoadError?: (key: string, reason: ModelLoadFailure) => void;
  /** API 연결 시 같은 만료 URL 대신 새 주소를 받는 재시도입니다. */
  onRetry?: () => void;
  /** 주변 화면이 이미 치수·부피를 표시하면 중복 표시를 피합니다. 기본 true */
  showDimensions?: boolean;
  /** 넓은 화면에서 상위 flex 칸의 남은 높이를 채웁니다. */
  fillDesktop?: boolean;
  /**
   * 누르고 있는 동안 대신 보일 모델(말로 만든 모양의 처음 모양, S15P31D110-236). 함께 불러 두고,
   * holding이면 카메라 각도를 그대로 둔 채 이 모델로 바꿔 보입니다.
   */
  holdModel?: ViewerModel | null;
  /**
   * 누르는 동안 보일 모델의 실제 치수(mm). 있으면 그 모델을 보이는 동안 그 크기로 바닥 눈금을 깐다.
   * 없으면 그동안 눈금을 걷는다(고른 모양의 눈금을 다른 크기의 모델 아래에 두지 않는다) (5차 QA 21번)
   */
  holdDimensionsMm?: ModelDimensionsMm | null;
  holding?: boolean;
  /**
   * 파일 1단위가 몇 mm인지 (mm 1, inch 25.4). 서버 치수(dimensionsMm)가 아직 없을 때 파일 좌표 크기에 곱해 바닥 눈금을 깐다.
   * 서버에 올리는 중인 첫 화면 미리보기가 쓴다 (S15P31D110-370)
   */
  sourceUnitMm?: number;
  /** 모델 위에 찍을 점. 모델에 가려도 보이게 그린다 */
  markers?: readonly ViewerMarker[];
  /** 뷰어 왼쪽 위 모서리에 둘 단추 (오른쪽 위는 '시점 초기화') */
  corner?: ReactNode;
  className?: string;
};
