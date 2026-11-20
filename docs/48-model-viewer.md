# S15P31D110-48 STL·OBJ 기본 3D 뷰어 인계

## 구현과 참조

[오리누 테스트 페이지](https://orinu-camera-lab-1019.inchihyeong.chatgpt.site/quote/)의 React Three Fiber + Three.js 구성을 따른다. `Canvas frameloop="demand"`, DPR 1~1.5, 감쇠 없는 `OrbitControls`, 회색 레진·조명·카메라 방향을 재사용했다. 초기 카메라 거리는 모델 반경과 화면 비율에 맞춘다. 표시용 geometry만 중심 이동·최대 길이 3으로 정규화하고, 표시 치수는 외부의 mm 값을 사용한다.

- 마우스: 왼쪽 드래그 회전, 휠 확대·축소, 오른쪽 드래그 이동
- 터치: 한 손가락 회전, 두 손가락 확대·축소·이동
- 키보드: canvas에 포커스 후 화살표 회전, `+`·`-` 확대·축소, `Home` 초기화
- `시점 초기화`: 이동·회전·확대를 모델에 맞춘 처음 시점으로 복원
- 파일 없음, URL 대기, 다운로드·파싱 중, 오류·수동 재시도, WebGL 미지원 안내
- 파일 변경 시 이전 요청 중단, 뒤늦은 결과 폐기, 실패·교체·제거 시 geometry 정리. material·renderer는 Fiber가 관리하고 controls 이벤트는 effect에서 해제한다.

## 민석님 연결 예시

`frontend/src/features/model-viewer/components/model-viewer.tsx`의 `ModelViewer`는 클라이언트 컴포넌트다. API를 직접 조회하지 않으며 주소와 치수를 받는다.

```tsx
import { ModelViewer } from '@/features/model-viewer/components/model-viewer';
import type { ViewerModel } from '@/features/model-viewer/types';

const originalFormat =
  selectedFile?.format === 'STL'
    ? 'stl'
    : selectedFile?.format === 'OBJ'
      ? 'obj'
      : null;
const model: ViewerModel | null =
  selectedFile && originalFormat
    ? {
        key: selectedFile.fileId,
        url: download?.url ?? null,
        // PREVIEW는 원본 확장자가 OBJ여도 binary STL이다.
        format: download?.source === 'PREVIEW' ? 'stl' : originalFormat,
        label: selectedFile.originalName,
      }
    : null;

<ModelViewer
  model={model}
  dimensionsMm={analysis?.bboxMm ?? null}
  onLoadError={(key) => {
    // -56에서 현재 파일인지 확인하고 만료된 서명 URL을 제한적으로 재발급한다.
    // 파싱 실패·권한 오류 등 모든 실패를 무한 자동 재시도하지 않는다.
    handlePreviewLoadError(key);
  }}
/>;
```

위 예시의 API 조회·`handlePreviewLoadError`는 -56에서 연결할 화면 측 책임이다. `format`은 연결 계층에서 `'stl' | 'obj'`로 좁혀서 전달하며 URL의 확장자를 추측하지 않는다. `key`는 파일·분석 버전을 식별하며, 실제 URL이나 형식이 바뀌어도 새로 불러온다. `model=null`은 파일 없음, `model.url=null`은 주소 대기다. 주소·다운로드 오류 본문은 화면이나 로그에 출력하지 않는다.

`dimensionsMm`는 유한한 0 이상의 x·y·z만 표시한다. 값이 없거나 올바르지 않으면 치수 대기 문구를 보인다. OBJ 단위가 inch여도 이 값은 이미 mm로 변환된 서버 측정값이어야 한다. 표시용 정규화 geometry로 치수를 다시 계산하지 않는다.

`model-jobs/components/model-viewer-slot.tsx`의 기존 계약에는 `glb`·mm 격자가 있다. 이번 STL·OBJ 컴포넌트로 그 계약을 덮어쓰거나 GLB를 OBJ로 처리하지 않았다. 말로 만들기 GLB·격자 연결은 해당 확장 작업에서 처리한다. 이번에는 견적·말로 만들기의 기존 자리 표시를 교체하지 않는다.

## 샘플 확인

```text
pnpm --filter frontend dev
http://localhost:3001/dev/model-viewer
```

다른 개발 서버가 3001을 쓰고 있으면 별도 포트를 지정한다. 개발 환경에서만 페이지를 제공하며 운영 빌드에서는 404다. `/samples/viewer/block.stl`, `block.obj`는 직접 작성한 20 × 30 × 10mm 블록이다. 버튼으로 두 형식의 교체·파일 없음·로딩·404·잘못된 파일·컴포넌트 제거를 확인할 수 있다. 샘플 파일은 개인정보·실제 고객 데이터를 포함하지 않는다.

## 검증과 MR 범위

- 2026-11-05 실행 결과: frontend 전체 ESLint 통과, Next.js 운영 빌드·TypeScript 검사 통과, Vitest 128개 파일·1,309개 테스트 통과(이번 추가 13개).
- 자동 회귀: 실제 ASCII STL·OBJ, solid 헤더 binary STL, 여러 OBJ 오브젝트·음수 인덱스·다각형, 잘못된 좌표·면 없는 파일 거절, 외부 치수 표시, 오류·재시도, 모델 교체 중 지연 결과 폐기 및 geometry 정리를 확인한다.
- 브라우저: 샘플 STL·OBJ 표시, 회전·확대·초기화, 상태 전환과 375px 폭을 확인한다.
- **실제 API 미연결**: 샘플 정적 URL만 검증한다. 파일 조회·분석 폴링·서명 URL 재발급·회원/비회원 인증·삭제/소유권 변경은 S15P31D110-56 범위다.
- **성능 측정 미포함**: 기존과 같은 demand 렌더링 설정을 적용했으나, 10MiB 이하 첫 표시 3초나 대용량 서버 미리보기는 검증하지 않았다(S15P31D110-57).
- 기존 테스트 페이지와 같이 600만 정점 초과는 미리보기 오류로 안내한다. 45만 정점 미만은 정점 병합 후 법선을 다시 계산한다. 정점을 공유하는(색인 있는) GLB, 즉 말로 만든 결과는 면 수와 상관없이 색인 그대로 법선을 구하고 이웃 법선을 2회 평균내 복셀 계단의 픽셀 무늬를 흐린다(정점 위치는 그대로). 큰 파일 파싱은 아직 메인 스레드에서 진행하므로 worker 분리·측정은 -57에서 판단한다.
- MR 영역 라벨: `FE`, 기능 우선순위: `P0`. 제목 예: `feat(fe): STL·OBJ 기본 3D 뷰어 구현 (S15P31D110-48)`. 샘플 검증 범위와 실제 API 미연결 사실을 MR 본문에도 명시한다.
