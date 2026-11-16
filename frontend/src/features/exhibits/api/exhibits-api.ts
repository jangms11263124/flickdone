import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

export type PublicExhibit = ApiResponse<'/exhibits/{number}', 'get'>;
export type PublicExhibits = ApiResponse<'/exhibits', 'get'>;
export type ExhibitDonationEstimate = ApiResponse<
  '/exhibits/{number}/donation-estimate',
  'get'
>;

export function fetchExhibitDonationEstimate(
  number: number,
  signal?: AbortSignal,
) {
  return apiRequest<ExhibitDonationEstimate>(
    `/exhibits/${number}/donation-estimate`,
    {
      auth: false,
      signal,
    },
  );
}

export function fetchPublicExhibits(
  signal?: AbortSignal,
): Promise<PublicExhibits> {
  return apiRequest('/exhibits', { auth: false, signal });
}

export function createExhibitQuote(number: number, signal?: AbortSignal) {
  return apiRequest<ApiResponse<'/exhibits/{number}/quote', 'post'>>(
    `/exhibits/${number}/quote`,
    { method: 'POST', signal },
  );
}
export type AdminExhibit = ApiResponse<
  '/admin/exhibits',
  'get'
>['items'][number];
export type ExhibitCreate = ApiRequestBody<'/admin/exhibits', 'post'>;
export type ExhibitUpdate = ApiRequestBody<
  '/admin/exhibits/{exhibitId}',
  'patch'
>;
export type AudioUpload = ApiResponse<
  '/admin/exhibits/{exhibitId}/audio-url',
  'post'
>;

/** MP3 한도 (docs/api.md 15장) */
export const AUDIO_CONTENT_TYPE = 'audio/mpeg';
export const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

/** 번호로 작품 설명·재생 주소 (GET /exhibits/{number}, 로그인 없음). audioUrl은 5분 뒤 만료 */
export function fetchExhibit(
  number: number,
  signal?: AbortSignal,
): Promise<PublicExhibit> {
  return apiRequest<PublicExhibit>(`/exhibits/${number}`, {
    auth: false,
    signal,
  });
}

/** 전체 작품 (GET /admin/exhibits). 숨긴 작품 포함, 번호순 */
export function fetchAdminExhibits(
  signal?: AbortSignal,
): Promise<{ items: AdminExhibit[] }> {
  return apiRequest('/admin/exhibits', { signal });
}

export function createExhibit(body: ExhibitCreate): Promise<AdminExhibit> {
  return apiRequest('/admin/exhibits', { method: 'POST', body });
}

/** 보낸 값만 바꾼다. hidden으로 숨기기·다시 보이기 */
export function updateExhibit(
  exhibitId: string,
  body: ExhibitUpdate,
): Promise<AdminExhibit> {
  return apiRequest(`/admin/exhibits/${encodeURIComponent(exhibitId)}`, {
    method: 'PATCH',
    body,
  });
}

/** MP3 올릴 5분짜리 서명 PUT 주소 */
export function requestAudioUpload(
  exhibitId: string,
  sizeBytes: number,
): Promise<AudioUpload> {
  return apiRequest(
    `/admin/exhibits/${encodeURIComponent(exhibitId)}/audio-url`,
    {
      method: 'POST',
      body: { contentType: AUDIO_CONTENT_TYPE, sizeBytes },
    },
  );
}

/** 올린 MP3를 확인하고 작품에 연결한다(이전 음성 교체) */
export function completeAudio(
  exhibitId: string,
  uploadKey: string,
): Promise<AdminExhibit> {
  return apiRequest(
    `/admin/exhibits/${encodeURIComponent(exhibitId)}/audio/complete`,
    { method: 'POST', body: { uploadKey } },
  );
}
