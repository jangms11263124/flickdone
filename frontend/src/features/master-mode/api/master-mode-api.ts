import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

/** 말로 만들기 마스터 모드 설정 (GET /admin/master-mode, 관리자 전용) */
export type DemoSettings = ApiResponse<'/admin/master-mode', 'get'>;
export type DemoSettingsPatch = ApiRequestBody<'/admin/master-mode', 'patch'>;
export type DemoModelUpload = ApiResponse<
  '/admin/master-mode/model-url',
  'post'
>;
export type DemoBlocker = DemoSettings['blockers'][number];

/** 서버가 받는 시연 모델 상한 (docs/api.md 14장 마스터 모드) */
export const MAX_DEMO_MODEL_BYTES = 50 * 1024 * 1024;
export const DEMO_DELAY_RANGE = { min: 5, max: 600 } as const;

export function fetchDemoSettings(signal?: AbortSignal): Promise<DemoSettings> {
  return apiRequest('/admin/master-mode', { signal });
}

/** 견적 DFM 검증 상태 (운영자 · 관리자, 백오피스 배너용) */
export type DfmCheckStatus = ApiResponse<'/admin/master-mode/dfm-check', 'get'>;

export function fetchDfmCheck(signal?: AbortSignal): Promise<DfmCheckStatus> {
  return apiRequest('/admin/master-mode/dfm-check', { signal });
}

/** 관리자가 DFM 검증을 바꾸면 같은 탭의 배너가 바로 다시 읽도록 알린다 */
export const DFM_CHECK_CHANGED = 'flickdone:dfm-check-changed';

/** 보낸 값만 바꾼다 */
export function updateDemoSettings(
  body: DemoSettingsPatch,
): Promise<DemoSettings> {
  return apiRequest('/admin/master-mode', { method: 'PATCH', body });
}

/** STL 올릴 5분짜리 서명 PUT 주소 */
export function requestDemoModelUpload(
  sizeBytes: number,
): Promise<DemoModelUpload> {
  return apiRequest('/admin/master-mode/model-url', {
    method: 'POST',
    body: { sizeBytes },
  });
}

/** 올린 STL로 시연 모델을 바꾼다(미리보기 · 형상 분석 요청). 분석이 끝날 때까지 마스터 모드는 꺼진다 */
export function completeDemoModel(
  uploadKey: string,
  fileName: string,
): Promise<DemoSettings> {
  return apiRequest('/admin/master-mode/model/complete', {
    method: 'POST',
    body: { uploadKey, fileName },
  });
}

/** 지금 시연 모델을 다시 분석한다(분석기 버전이 바뀌었거나 화면용 미리보기가 없는 옛 분석일 때). 켜짐 · 꺼짐은 그대로 */
export function reanalyzeDemoModel(): Promise<DemoSettings> {
  return apiRequest('/admin/master-mode/model/reanalyze', { method: 'POST' });
}
