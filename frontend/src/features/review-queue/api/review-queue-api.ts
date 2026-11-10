import { apiRequest } from '@/lib/api';
import type { ApiResponse } from '@/shared/types/api';
import type {
  ReviewQueueSource,
  ReviewResolution,
  ReviewTaskDetail,
  ReviewTaskPage,
} from '../types';

/**
 * 실제 검토 큐 API (docs/api.md 6장). OPERATOR·ADMIN만 호출할 수 있고,
 * 401(토큰 만료)은 apiRequest가 갱신한 뒤 한 번 다시 보낸다.
 * 승인·반려는 멱등성 키가 없다. 같은 건을 두 번 처리하면 서버가 409(REVIEW_ALREADY_RESOLVED)로 막는다.
 */
export const reviewQueueApi: ReviewQueueSource = {
  list(query, signal) {
    return apiRequest<ReviewTaskPage>('/admin/review-tasks', {
      query,
      signal,
    });
  },
  detail(taskId, signal) {
    return apiRequest<ReviewTaskDetail>(
      `/admin/review-tasks/${encodeURIComponent(taskId)}`,
      { signal },
    );
  },
  approve(taskId, input) {
    return apiRequest<ReviewResolution>(
      `/admin/review-tasks/${encodeURIComponent(taskId)}/approve`,
      { method: 'POST', body: input },
    );
  },
  reject(taskId, input) {
    return apiRequest<ReviewResolution>(
      `/admin/review-tasks/${encodeURIComponent(taskId)}/reject`,
      { method: 'POST', body: input },
    );
  },
  adjust(taskId, input) {
    return apiRequest<ReviewResolution>(
      `/admin/review-tasks/${encodeURIComponent(taskId)}/adjust`,
      { method: 'POST', body: input },
    );
  },
  reanalyze(fileId, signal) {
    return apiRequest<ApiResponse<'/admin/files/{fileId}/reanalyze', 'post'>>(
      `/admin/files/${encodeURIComponent(fileId)}/reanalyze`,
      { method: 'POST', signal },
    );
  },
};
