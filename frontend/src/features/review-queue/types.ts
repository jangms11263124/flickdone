import type { ApiQuery, ApiResponse } from '@/shared/types/api';

export type ReviewTaskPage = ApiResponse<'/admin/review-tasks', 'get'>;
export type ReviewTask = ReviewTaskPage['items'][number];
export type ReviewTaskDetail = ApiResponse<
  '/admin/review-tasks/{taskId}',
  'get'
>;
export type ReviewTaskStatus = ReviewTask['status'];
export type ReviewTaskQuery = Required<
  Pick<ApiQuery<'/admin/review-tasks', 'get'>, 'status' | 'page' | 'size'>
> & { reason?: string };

/** 51은 샘플 응답으로 검증한다. 실제 API 연결 시 이 경계의 구현을 교체한다. */
export interface ReviewQueueSource {
  list(query: ReviewTaskQuery, signal: AbortSignal): Promise<ReviewTaskPage>;
  detail(taskId: string, signal: AbortSignal): Promise<ReviewTaskDetail>;
}
