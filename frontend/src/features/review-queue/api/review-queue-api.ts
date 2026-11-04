import { apiRequest } from '@/lib/api';
import type {
  ReviewQueueSource,
  ReviewTaskDetail,
  ReviewTaskPage,
} from '../types';

/**
 * 실제 검토 큐 API (docs/api.md 6장). OPERATOR·ADMIN만 호출할 수 있고,
 * 401(토큰 만료)은 apiRequest가 갱신한 뒤 한 번 다시 보낸다.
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
};
