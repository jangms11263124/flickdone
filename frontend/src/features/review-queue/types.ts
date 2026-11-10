import type { FileAnalysis } from '@/features/files/api/files-api';
import type { ApiQuery, ApiRequestBody, ApiResponse } from '@/shared/types/api';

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

export type ReviewApproveInput = NonNullable<
  ApiRequestBody<'/admin/review-tasks/{taskId}/approve', 'post'>
>;
export type ReviewRejectInput = ApiRequestBody<
  '/admin/review-tasks/{taskId}/reject',
  'post'
>;
export type ReviewAdjustInput = ApiRequestBody<
  '/admin/review-tasks/{taskId}/adjust',
  'post'
>;
export type ReviewAdjustItem = ReviewAdjustInput['items'][number];
/** 승인·반려 성공 응답. 처리 뒤 견적 상태와 새 유효기간(승인)을 알려 준다 */
export type ReviewResolution = ApiResponse<
  '/admin/review-tasks/{taskId}/approve',
  'post'
>;

/** 화면이 검토 큐를 읽고 처리하는 경계. 테스트는 이 경계를 대체해 검증한다. */
export interface ReviewQueueSource {
  list(query: ReviewTaskQuery, signal: AbortSignal): Promise<ReviewTaskPage>;
  detail(taskId: string, signal: AbortSignal): Promise<ReviewTaskDetail>;
  approve(taskId: string, input: ReviewApproveInput): Promise<ReviewResolution>;
  reject(taskId: string, input: ReviewRejectInput): Promise<ReviewResolution>;
  adjust(taskId: string, input: ReviewAdjustInput): Promise<ReviewResolution>;
  reanalyze?(fileId: string, signal: AbortSignal): Promise<FileAnalysis>;
}
